/** Milliseconds since epoch for an ISO timestamp (tolerates >ms fractions and +00:00 offsets). */
export function isoMs(ts: string): number {
  return Date.parse(ts.replace(/(\.\d{3})\d+/, '$1'));
}

/** Last-write-wins on the client clock: the newer updatedAt wins; ties go to remote. */
export function mergeRow(
  local: { updatedAt: string } | null,
  remote: { updatedAt: string },
): 'take_remote' | 'keep_local' {
  if (!local) return 'take_remote';
  return isoMs(remote.updatedAt) >= isoMs(local.updatedAt) ? 'take_remote' : 'keep_local';
}
