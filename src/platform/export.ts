import { Platform } from "react-native";
import type { Repository, TableName } from "../data/repository";
import { presentBudget } from "../domain/backup";
import { categoryName } from "../domain/budget";
import { checksumOf } from "../domain/checksum";
import { CURRENCIES } from "../domain/currency";
import { csvField } from "../domain/csv";
import { pacer } from "../domain/pacer";
import type {
  Account,
  Budget,
  Category,
  CategoryGroup,
  Payee,
  Subtransaction,
  Transaction,
} from "../domain/types";

export const EXPORT_TABLES: TableName[] = [
  "budgets",
  "accounts",
  "category_groups",
  "categories",
  "payees",
  "scheduled_transactions",
  "transactions",
  "subtransactions",
  "assignments",
  "transfer_shortcuts",
  "rates",
  "budget_settings",
];

/** Every table (live rows only) plus `{version, exportedAt, checksum, budget}`, as pretty JSON. `readBackup` reads it. */
export async function exportJson(
  repo: Repository,
  now: Date = new Date(),
): Promise<string> {
  const tables: Record<string, unknown[]> = {};
  for (const t of EXPORT_TABLES) tables[t] = await repo.list(t);
  const budget =
    presentBudget(
      tables.budgets as Budget[],
      tables.categories as Category[],
    ) ?? null;
  const file = {
    version: 1,
    exportedAt: now.toISOString(),
    checksum: "",
    budget,
    ...tables,
  };
  file.checksum = await checksumOf(file, pacer());
  return JSON.stringify(file, null, 2);
}

export const CSV_HEADER =
  "Date,Account,Payee,Category group,Category,Memo,Amount,Currency,Amount IQD,Transfer account,Approved";

export { csvField };

/** Minor units as a plain major-unit decimal with an ASCII sign (machine-readable). */
export function plainAmount(minor: number, decimals: number): string {
  const str = String(Math.abs(minor)).padStart(decimals + 1, "0");
  const num =
    decimals > 0 ? `${str.slice(0, -decimals)}.${str.slice(-decimals)}` : str;
  return minor < 0 ? `-${num}` : num;
}

/** rateMilli / 1000 without float noise: "1310", "1500.5", "1.234". */
export function plainRate(rateMilli: number): string {
  const whole = Math.trunc(rateMilli / 1000);
  const frac = String(rateMilli % 1000)
    .padStart(3, "0")
    .replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}

export type CsvLookup = {
  accounts: Account[];
  categories: Category[];
  groups: CategoryGroup[];
  payees: Payee[];
  subtransactions: Subtransaction[];
};
export type CsvItem = { tx: Transaction; parts?: Subtransaction[] | null };

/**
 * BOM, header and one CRLF-ended row per transaction. A split writes one row per part: the given
 * `parts`, else all its live subtransactions.
 */
export function transactionsCsv(items: CsvItem[], lookup: CsvLookup): string {
  const account = new Map(lookup.accounts.map((a) => [a.id, a]));
  const category = new Map(lookup.categories.map((c) => [c.id, c]));
  const group = new Map(lookup.groups.map((g) => [g.id, g.name]));
  const payee = new Map(lookup.payees.map((p) => [p.id, p.name]));
  const subsOf = new Map<string, Subtransaction[]>();
  for (const s of lookup.subtransactions) {
    if (s.deleted) continue;
    const list = subsOf.get(s.transactionId);
    if (list) list.push(s);
    else subsOf.set(s.transactionId, [s]);
  }

  const lines = [CSV_HEADER];
  for (const { tx: t, parts } of items) {
    const acc = account.get(t.accountId);
    const currency = acc?.currency ?? "IQD";
    const decimals = CURRENCIES[currency].decimals;
    const row = (
      categoryId: string | null,
      memo: string | null,
      amount: number,
      amountIqd: number,
    ) => {
      const cat = categoryId ? category.get(categoryId) : undefined;
      lines.push(
        [
          t.date,
          acc?.name ?? "",
          t.payeeId ? (payee.get(t.payeeId) ?? "") : "",
          cat && cat.systemKey !== "rta" ? (group.get(cat.groupId) ?? "") : "",
          cat ? categoryName(cat) : "",
          memo ?? "",
          plainAmount(amount, decimals),
          currency,
          String(amountIqd),
          t.kind === "transfer" && t.transferAccountId
            ? (account.get(t.transferAccountId)?.name ?? "")
            : "",
          t.approved ? "yes" : "no",
        ]
          .map(csvField)
          .join(","),
      );
    };
    if (t.kind === "split") {
      for (const s of parts ?? subsOf.get(t.id) ?? [])
        row(s.categoryId, s.name ?? t.name, s.amount, s.amountIqd);
    } else {
      row(t.categoryId, t.name, t.amount, t.amountIqd);
    }
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

/** Every live non-revaluation transaction, oldest first (both transfer legs; splits expanded). */
export async function exportTransactionsCsv(repo: Repository): Promise<string> {
  const [accounts, categories, groups, payees, txs, subtransactions] =
    await Promise.all([
      repo.list<Account>("accounts"),
      repo.list<Category>("categories"),
      repo.list<CategoryGroup>("category_groups"),
      repo.list<Payee>("payees"),
      repo.list<Transaction>("transactions"),
      repo.list<Subtransaction>("subtransactions"),
    ]);
  const items = txs
    .filter((t) => t.kind !== "revaluation" && !t.deleted)
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        (a.time ?? "").localeCompare(b.time ?? "") ||
        a.id.localeCompare(b.id),
    )
    .map((tx) => ({ tx }));
  return transactionsCsv(items, {
    accounts,
    categories,
    groups,
    payees,
    subtransactions,
  });
}

export const pad2 = (n: number) => String(n).padStart(2, "0");
/** Local date as YYYY-MM-DD for file names. */
export function fileDate(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}
export const jsonFileName = (now?: Date) => `budget-${fileDate(now)}.json`;
export const searchCsvFileName = (now?: Date) =>
  `search-${fileDate(now)}.csv`;
export const csvFileName = (now?: Date) => `transactions-${fileDate(now)}.csv`;

/** Android: write to the cache dir and open the share sheet. Web: download through an anchor. */
export async function shareFile(
  name: string,
  content: string,
  mime: string,
): Promise<void> {
  if (Platform.OS === "web") {
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Revoking at once can cancel the download in Firefox and Safari: give it time to start.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  const { File, Paths } = await import("expo-file-system");
  const Sharing = await import("expo-sharing");
  const file = new File(Paths.cache, name);
  file.create({ overwrite: true });
  file.write(content);
  await Sharing.shareAsync(file.uri, { mimeType: mime, dialogTitle: name });
}
