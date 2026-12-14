import { reloadAppAsync } from 'expo';

/** Restarts the JS bundle so the palette written at boot is re-read. */
export async function reloadApp(): Promise<void> {
  await reloadAppAsync('Appearance changed');
}
