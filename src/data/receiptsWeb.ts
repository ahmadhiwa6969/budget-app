import { uuidv7 } from 'uuidv7';
import { isPhotoId, type Receipt } from '../domain/receipts';
import { type ReceiptRemote, RemoteError } from './receiptRemote';
import { checkPhoto, type NewPhoto, type Picture, type ReceiptStore } from './receiptStore';
import { createReceiptServices } from './receiptServices';
import type { Repository } from './repository';

export const PHOTO_NOT_SENT = "The photo couldn't be uploaded. Check your connection and try again.";
export const PHOTO_NOT_TAKEN = "The server didn't accept this photo. Try another one.";

/** After a picture wasn't found or not reached, the server isn't asked for it again for so long. */
const ASK_AGAIN_MS = 5000;

/**
 * The photos in the browser, which keeps nothing: the picture is on the server before its row is written. Pictures of removed photos
 * are left to the phones (receiptQueue.ts), which can wait for a day. `remote` is null only in the build for tests.
 */
export function createWebReceipts({ repo, remote }: { repo: Repository; remote: ReceiptRemote | null }): ReceiptStore {
  const services = createReceiptServices(repo);
  const urls = new Map<string, string>();
  const looking = new Map<string, Promise<Picture>>();
  const failed = new Map<string, { at: number; picture: Picture }>();
  let isStopped = false;

  function keep(id: string, bytes: Uint8Array): Picture {
    if (isStopped) return { state: 'unreachable' };
    const uri = urls.get(id) ?? URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'image/jpeg' }));
    urls.set(id, uri);
    failed.delete(id);
    return { state: 'ready', uri };
  }

  async function look(id: string): Promise<Picture> {
    if (!remote) return { state: 'missing' };
    const before = failed.get(id);
    if (before && Math.abs(Date.now() - before.at) < ASK_AGAIN_MS) return before.picture;
    const bytes = await remote.download(id).catch(() => undefined);
    if (bytes) return keep(id, bytes);
    const picture: Picture = { state: bytes === null ? 'missing' : 'unreachable' };
    failed.set(id, { at: Date.now(), picture });
    return picture;
  }

  return {
    async add({ transactionId, bytes, width, height, id = uuidv7() }: NewPhoto): Promise<Receipt> {
      checkPhoto(bytes);
      await services.checkNewReceipt(transactionId, id);
      try {
        await remote?.upload(id, bytes);
      } catch (e) {
        throw new Error(e instanceof RemoteError && e.kind === 'refused' ? PHOTO_NOT_TAKEN : PHOTO_NOT_SENT);
      }
      // If this fails, the picture stays on the server without a row: the answer may be all that was lost.
      const saved = await services.addReceipt({ id, transactionId, size: bytes.length, width, height });
      keep(id, bytes);
      return saved;
    },
    remove: (id) => services.removeReceipt(id),
    undoRemove: (id) => services.undoRemoveReceipt(id),
    async picture(id) {
      if (!isPhotoId(id)) return { state: 'missing' };
      if (isStopped) return { state: 'unreachable' };
      const uri = urls.get(id);
      if (uri) return { state: 'ready', uri };
      let run = looking.get(id);
      if (!run) looking.set(id, (run = look(id).finally(() => looking.delete(id))));
      return run;
    },
    uploads: async () => new Map(),
    retry: async () => {},
    run: async () => {},
    async stop() {
      isStopped = true;
      for (const uri of urls.values()) URL.revokeObjectURL(uri);
      urls.clear();
    },
    start: () => void (isStopped = false),
    onChange: () => () => {},
  };
}
