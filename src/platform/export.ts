import { Platform } from "react-native";
import type { Repository, TableName } from "../data/repository";
import { CURRENCIES } from "../domain/currency";
import type {
  Account,
  Budget,
  Category,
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
];

/** Every table (live rows only) plus `{version, exportedAt, budget}`, as pretty JSON. */
export async function exportJson(
  repo: Repository,
  now: Date = new Date(),
): Promise<string> {
  const tables: Record<string, unknown[]> = {};
  for (const t of EXPORT_TABLES) tables[t] = await repo.list(t);
  const budget = (tables.budgets[0] as Budget | undefined) ?? null;
  return JSON.stringify(
    { version: 1, exportedAt: now.toISOString(), budget, ...tables },
    null,
    2,
  );
}

export const CSV_HEADER =
  "date,account,payee,name,category,amount,currency,amount_iqd,rate,cleared";

/** RFC 4180: quote fields containing a comma, quote or line break; double inner quotes. */
export function csvField(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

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

/** One line per non-deleted transaction (revaluations skipped); splits expand into one line per part. */
export async function exportTransactionsCsv(repo: Repository): Promise<string> {
  const [accounts, categories, payees, txs, subs] = await Promise.all([
    repo.list<Account>("accounts"),
    repo.list<Category>("categories"),
    repo.list<Payee>("payees"),
    repo.list<Transaction>("transactions"),
    repo.list<Subtransaction>("subtransactions"),
  ]);
  const account = new Map(accounts.map((a) => [a.id, a]));
  const category = new Map(categories.map((c) => [c.id, c.name]));
  const payee = new Map(payees.map((p) => [p.id, p.name]));
  const accountName = (id: string | null) =>
    id ? (account.get(id)?.name ?? "") : "";

  const sorted = txs
    .filter((t) => t.kind !== "revaluation")
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        (a.time ?? "").localeCompare(b.time ?? "") ||
        a.id.localeCompare(b.id),
    );

  const lines = [CSV_HEADER];
  for (const t of sorted) {
    const acc = account.get(t.accountId);
    const currency = acc?.currency ?? "IQD";
    const decimals = CURRENCIES[currency].decimals;
    const line = (
      categoryText: string,
      name: string | null,
      amount: number,
      amountIqd: number,
    ) =>
      lines.push(
        [
          t.date,
          acc?.name ?? "",
          t.payeeId ? (payee.get(t.payeeId) ?? "") : "",
          name ?? "",
          categoryText,
          plainAmount(amount, decimals),
          currency,
          String(amountIqd),
          plainRate(t.rateMilli),
          t.cleared,
        ]
          .map(csvField)
          .join(","),
      );
    if (t.kind === "split") {
      for (const s of subs.filter((x) => x.transactionId === t.id))
        line(
          category.get(s.categoryId) ?? "",
          s.name ?? t.name,
          s.amount,
          s.amountIqd,
        );
    } else if (t.kind === "transfer") {
      line(
        `Transfer: ${accountName(t.transferAccountId)}`,
        t.name,
        t.amount,
        t.amountIqd,
      );
    } else {
      line(
        t.categoryId ? (category.get(t.categoryId) ?? "") : "",
        t.name,
        t.amount,
        t.amountIqd,
      );
    }
  }
  return lines.join("\n") + "\n";
}

export const pad2 = (n: number) => String(n).padStart(2, "0");
/** Local date as YYYY-MM-DD for file names. */
export function fileDate(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}
export const jsonFileName = (now?: Date) => `budget-${fileDate(now)}.json`;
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
