/** Web file pick for the Money Lover import: a hidden file input, then the file's bytes. */
import { FILE_TOO_BIG, MAX_IMPORT_BYTES } from './importLimit';

export { FILE_TOO_BIG, MAX_IMPORT_BYTES };

export type PickedFile = { name: string; bytes: Uint8Array };

/** The picked file, or null when the pick was cancelled. A file over the cap is refused before it is read. */
export function pickFile(): Promise<PickedFile | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv';
    input.style.display = 'none';
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      input.remove();
      fn();
    };
    input.addEventListener('cancel', () => finish(() => resolve(null)));
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (!file) return finish(() => resolve(null));
      if (file.size > MAX_IMPORT_BYTES) return finish(() => reject(new Error(FILE_TOO_BIG)));
      file.arrayBuffer().then(
        (buf) => finish(() => resolve({ name: file.name, bytes: new Uint8Array(buf) })),
        (e) => finish(() => reject(e)),
      );
    });
    document.body.appendChild(input);
    input.click();
  });
}
