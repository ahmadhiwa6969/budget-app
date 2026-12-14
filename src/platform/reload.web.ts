/** Reloads the page so the palette written at boot is re-read. */
export async function reloadApp(): Promise<void> {
  window.location.reload();
}
