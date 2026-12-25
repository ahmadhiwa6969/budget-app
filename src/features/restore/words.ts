import { type BackupSummary, BackupError } from '../../domain/backup';
import { CHANGED_MEANWHILE } from '../../data/restore';
import { formatMoney } from '../../domain/money';
import { count, longDate } from '../import/format';
import { COPY_FAILED, type PreparedRestore, RESTORE_FAILED, RESTORE_OFFLINE, RESTORE_SYNC_FAILED } from './restore';

export const FILE_UNREADABLE = "This file couldn't be opened. Save it on this phone first, then choose it again.";
export const COPY_UNREADABLE = "This copy couldn't be opened.";
export const COPY_NOT_SHARED = "This copy couldn't be shared.";
const UNFORESEEN = 'Something went wrong, so nothing was changed. Try again.';
export const SAME_NUMBERS = 'Both sides show the same numbers.';
export const NO_RATE = 'Some foreign balances have no exchange rate.';
export const RESTORE_UNSENT =
  "Your restored budget isn't uploaded completely. If you sign out now, your account keeps a mix of the old and the restored budget.";
export const photosLost = (n: number) =>
  n === 1 ? "1 photo of a receipt isn't uploaded yet. It will be lost." : `${count(n)} photos of receipts aren't uploaded yet. They will be lost.`;
export const copiesDeleted = (n: number) =>
  n === 1 ? 'The copy of your budget on this phone will be deleted.' : `The ${count(n)} copies of your budget on this phone will be deleted.`;

const FOR_THE_OWNER = new Set([RESTORE_OFFLINE, RESTORE_SYNC_FAILED, COPY_FAILED, RESTORE_FAILED, CHANGED_MEANWHILE]);
/** What to show for an error of a restore. Any other one can hold rows, or words that mean nothing to the owner. */
export const failureText = (e: unknown): string =>
  e instanceof BackupError || (e instanceof Error && FOR_THE_OWNER.has(e.message)) ? e.message : UNFORESEEN;

const pad2 = (n: number) => String(n).padStart(2, '0');
/** `20 Dec 2026, 09:05`, by the clock of the phone. */
export function momentLabel(iso: string): string {
  const d = new Date(iso);
  return `${longDate(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`)}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
export const copyLabel = (c: { date: string; time: string }) => `${longDate(c.date)}, ${c.time}`;

export type CompareRow = { label: string; file: string; app: string; isDifferent: boolean };

/** The two sides, line by line. The date always differs, so that isn't marked. */
export function compareRows({ file, app }: Pick<PreparedRestore, 'file' | 'app'>): CompareRow[] {
  const row = (label: string, show: (s: BackupSummary) => string): CompareRow => {
    const [f, a] = [show(file), show(app)];
    return { label, file: f, app: a, isDifferent: f !== a };
  };
  return [
    { label: 'Date', file: momentLabel(file.exportedAt), app: 'Today', isDifferent: false },
    row('Budget', (s) => s.name),
    row('Accounts', (s) => count(s.accounts)),
    row('Categories', (s) => count(s.categories)),
    row('Transactions', (s) => count(s.transactions)),
    row('Latest transaction', (s) => (s.latestDate ? longDate(s.latestDate) : 'None')),
    row('Money on hand', (s) => formatMoney(s.total, 'IQD', { withCode: true })),
  ];
}

/** Ruling 6, in the order of what matters most. */
export function warnings({ later, file }: Pick<PreparedRestore, 'later' | 'file'>): string[] {
  const loose = Object.values(file.loose).reduce((sum, n) => sum + n, 0);
  return [
    later === 1 ? '1 transaction in the app is newer than this backup. It will be removed.' : `${count(later)} transactions in the app are newer than this backup. They will be removed.`,
    `${loose === 1 ? "1 row in this backup doesn't" : `${count(loose)} rows in this backup don't`} fit together. Check the numbers before you replace your budget.`,
    "This backup was made by an older version, so Budget can't tell whether something is missing from it.",
  ].filter((_, i) => [later > 0, loose > 0, !file.hasChecksum][i]);
}

/** What else the restore does, to know before it. */
export function notes({ entered, file: { leftOut } }: Pick<PreparedRestore, 'entered' | 'file'>): string[] {
  return [
    entered === 1
      ? '1 scheduled payment since then will be entered for you to approve.'
      : `${count(entered)} scheduled payments since then will be entered for you to approve.`,
    `${leftOut === 1 ? '1 setting' : `${count(leftOut)} settings`} in this backup can't be restored. Your money isn't affected.`,
  ].filter((_, i) => [entered > 0, leftOut > 0][i]);
}

export function doneLines({ file, entered }: Pick<PreparedRestore, 'file' | 'entered'>, syncs: boolean): string[] {
  return [
    `The app now has the backup from ${momentLabel(file.exportedAt)}.`,
    ...(entered > 0 ? [entered === 1 ? '1 scheduled payment was entered for you to approve.' : `${count(entered)} scheduled payments were entered for you to approve.`] : []),
    ...(syncs ? ['Your other devices follow once this phone and they have synced.'] : []),
    'A copy of the budget you had before is kept on this phone, under Backup and export.',
  ];
}
