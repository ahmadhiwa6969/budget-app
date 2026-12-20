import { categoryName } from './budget';
import { CURRENCIES } from './currency';
import { addMonths } from './reports';
import type { Account, Category, CategoryGroup, Payee, Subtransaction, Transaction } from './types';

export type DatePreset = 'all' | 'this_month' | 'last_month' | '3m' | 'this_year' | 'custom';

export const DATE_PRESETS: { key: DatePreset; label: string }[] = [
  { key: 'all', label: 'All time' },
  { key: 'this_month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
  { key: '3m', label: 'Last 3 months' },
  { key: 'this_year', label: 'This year' },
  { key: 'custom', label: 'Custom' },
];

export type TxType = 'expense' | 'income' | 'transfer';
export type CategoryFilter = { kind: 'category' | 'group'; id: string };

export type SearchFilters = {
  date: DatePreset;
  from: string | null;
  to: string | null;
  accountIds: string[];
  category: CategoryFilter | null;
  type: TxType | null;
  needsApproval: boolean;
  payeeId: string | null;
};

export const EMPTY_FILTERS: SearchFilters = {
  date: 'all',
  from: null,
  to: null,
  accountIds: [],
  category: null,
  type: null,
  needsApproval: false,
  payeeId: null,
};

// ---------- Text and number normalisation ----------

const CHAR_MAP: Record<string, string> = {
  'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ة': 'ه', 'ى': 'ي', 'ی': 'ي', 'ک': 'ك',
};
const ASCII = /^[\x00-\x7f]*$/;
const DIGIT_BASE: [number, number][] = [[0x0660, 0], [0x06f0, 0]];

/** Lowercase; strip tashkeel and tatweel; unify Arabic/Persian letter forms; ASCII digits; collapse whitespace. */
export function normaliseText(s: string): string {
  if (ASCII.test(s)) return s.toLowerCase().replace(/\s+/g, ' ').trim();
  let out = '';
  for (const ch of s.toLowerCase()) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x064b && c <= 0x0652) || c === 0x0640) continue;
    const mapped = CHAR_MAP[ch];
    if (mapped) {
      out += mapped;
      continue;
    }
    let digit = -1;
    for (const [start] of DIGIT_BASE) if (c >= start && c <= start + 9) digit = c - start;
    out += digit >= 0 ? String(digit) : ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** A token like `25,000`, `٢٥٠٠٠` or `12.5` as an exact amount; null when the token is not a number. */
export function numericToken(token: string): { minorFor(decimals: number): number | null } | null {
  const t = normaliseText(token).replace(/[,٬]/g, '').replace('٫', '.');
  const m = /^(\d+)(?:\.(\d+))?$/.exec(t);
  if (!m) return null;
  const whole = m[1];
  const frac = m[2] ?? '';
  return {
    minorFor(decimals: number) {
      if (frac.length > decimals) return null;
      return Number(whole + frac.padEnd(decimals, '0'));
    },
  };
}

// ---------- Dates ----------

const lastDay = (month: string) => {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return `${month}-${String(d).padStart(2, '0')}`;
};

/** Inclusive `YYYY-MM-DD` bounds of the date filter (null = open). */
export function dateBounds(f: SearchFilters, today: string): { from: string | null; to: string | null } {
  const month = today.slice(0, 7);
  switch (f.date) {
    case 'all':
      return { from: null, to: null };
    case 'this_month':
      return { from: `${month}-01`, to: lastDay(month) };
    case 'last_month': {
      const m = addMonths(month, -1);
      return { from: `${m}-01`, to: lastDay(m) };
    }
    case '3m':
      return { from: `${addMonths(month, -2)}-01`, to: lastDay(month) };
    case 'this_year':
      return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
    case 'custom':
      return { from: f.from, to: f.to };
  }
}

// ---------- Index ----------

export type SearchData = {
  accounts: Account[];
  categories: Category[];
  groups: CategoryGroup[];
  payees: Payee[];
  transactions: Transaction[];
  subtransactions: Subtransaction[];
};

type Entry = {
  tx: Transaction;
  /** The other leg of a transfer (the to-leg when `tx` is the from-leg), when it is live. */
  peer: Transaction | null;
  key: string;
  decimals: number;
  peerDecimals: number;
  parts: Subtransaction[] | null;
};

export type SearchIndex = {
  entries: Entry[];
  /** category id → group id, for group filters. */
  groupOf: Map<string, string>;
};

export type SearchHit = {
  tx: Transaction;
  /** What this row adds to the net total, in IQD. */
  countedIqd: number;
  /**
   * For a split: the live parts (only the ones matching a category filter, when one is set); null for
   * any other row.
   */
  parts: Subtransaction[] | null;
};

export function buildSearchIndex(data: SearchData): SearchIndex {
  const accounts = new Map(data.accounts.map((a) => [a.id, a]));
  const payees = new Map(data.payees.map((p) => [p.id, normaliseText(p.name)]));
  const accountText = new Map(data.accounts.map((a) => [a.id, normaliseText(a.name)]));
  const groups = new Map(data.groups.map((g) => [g.id, g.name]));
  const catTexts = new Map(
    data.categories.map((c) => [c.id, normaliseText(`${categoryName(c)} ${c.systemKey === 'rta' ? '' : (groups.get(c.groupId) ?? '')}`)]),
  );
  const groupOf = new Map(data.categories.map((c) => [c.id, c.groupId]));
  const live = new Map<string, Transaction>();
  for (const t of data.transactions) if (!t.deleted) live.set(t.id, t);

  const partsOf = new Map<string, Subtransaction[]>();
  for (const s of data.subtransactions) {
    if (s.deleted) continue;
    const list = partsOf.get(s.transactionId);
    if (list) list.push(s);
    else partsOf.set(s.transactionId, [s]);
  }

  const catText = (id: string | null) => (id === null ? '' : (catTexts.get(id) ?? ''));
  const decimalsOf = (accountId: string) => CURRENCIES[accounts.get(accountId)?.currency ?? 'IQD'].decimals;

  const entries: Entry[] = [];
  for (const t of live.values()) {
    if (t.kind === 'revaluation') continue;
    let peer: Transaction | null = null;
    if (t.kind === 'transfer') {
      const p = t.transferPeerId === null ? undefined : live.get(t.transferPeerId);
      peer = p ?? null;
      // A transfer shows once, as its from-leg; the to-leg only stands alone when its from-leg is gone.
      if (t.amount >= 0 && peer !== null && peer.amount < 0) continue;
      if (t.amount >= 0 && peer !== null) peer = null;
    }
    const parts = t.kind === 'split' ? (partsOf.get(t.id) ?? []) : null;
    const text = [
      t.payeeId === null ? '' : (payees.get(t.payeeId) ?? ''),
      t.name === null ? '' : normaliseText(t.name),
      catText(t.categoryId),
      accountText.get(t.accountId) ?? '',
      t.kind === 'transfer' ? (accountText.get(peer?.accountId ?? t.transferAccountId ?? '') ?? '') : '',
      ...(parts ?? []).map((s) => `${s.name === null ? '' : normaliseText(s.name)} ${catText(s.categoryId)}`),
    ].join(' ');
    entries.push({
      tx: t,
      peer,
      key: text,
      decimals: decimalsOf(t.accountId),
      peerDecimals: peer ? decimalsOf(peer.accountId) : 0,
      parts,
    });
  }
  return { entries, groupOf };
}

// ---------- Search ----------

const cmpDesc = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);

function compareHits(a: SearchHit, b: SearchHit): number {
  const x = a.tx;
  const y = b.tx;
  if (x.date !== y.date) return cmpDesc(x.date, y.date);
  if (x.time !== y.time) {
    if (x.time === null) return 1;
    if (y.time === null) return -1;
    return cmpDesc(x.time, y.time);
  }
  return cmpDesc(x.id, y.id);
}

export function searchTransactions(
  index: SearchIndex,
  query: string,
  filters: SearchFilters,
  today: string,
): { hits: SearchHit[]; count: number; netIqd: number } {
  const tokens = normaliseText(query).split(' ').filter(Boolean).map((text) => ({ text, num: numericToken(text) }));
  const { from, to } = dateBounds(filters, today);
  const accountSet = filters.accountIds.length > 0 ? new Set(filters.accountIds) : null;
  const cf = filters.category;
  const matchesCategory = (id: string | null) => {
    if (cf === null) return true;
    if (id === null) return false;
    return cf.kind === 'category' ? id === cf.id : index.groupOf.get(id) === cf.id;
  };

  const hits: SearchHit[] = [];
  for (const e of index.entries) {
    const t = e.tx;
    if (t.kind !== 'transfer' && accountSet !== null && !accountSet.has(t.accountId)) continue;

    // Which leg is shown, and what it counts for.
    let shown = t;
    let counted = t.amountIqd;
    if (t.kind === 'transfer') {
      const fromIn = accountSet === null || accountSet.has(t.accountId);
      const toAccount = e.peer?.accountId ?? t.transferAccountId;
      const toIn = accountSet === null || (toAccount !== null && accountSet.has(toAccount));
      if (accountSet !== null && !fromIn && !toIn) continue;
      if (accountSet === null || (fromIn && toIn)) counted = 0;
      else if (!fromIn && e.peer !== null) {
        shown = e.peer;
        counted = e.peer.amountIqd;
      } else if (!fromIn) {
        continue; // only the to-side is selected but its leg is not loaded
      }
    }

    if (from !== null && shown.date < from) continue;
    if (to !== null && shown.date > to) continue;
    if (filters.needsApproval && shown.approved) continue;
    if (filters.payeeId !== null && shown.payeeId !== filters.payeeId) continue;
    if (filters.type !== null) {
      const type: TxType | null = t.kind === 'transfer' ? 'transfer' : t.amount < 0 ? 'expense' : t.amount > 0 ? 'income' : null;
      if (type !== filters.type) continue;
    }

    let parts = e.parts;
    if (cf !== null) {
      if (parts !== null) {
        parts = parts.filter((p) => matchesCategory(p.categoryId));
        if (parts.length === 0) continue;
        counted = parts.reduce((s, p) => s + p.amountIqd, 0);
      } else if (!matchesCategory(t.categoryId)) continue;
    }

    let ok = true;
    for (const tok of tokens) {
      if (e.key.includes(tok.text)) continue;
      if (tok.num !== null) {
        const own = tok.num.minorFor(e.decimals);
        if (own !== null && Math.abs(t.amount) === own) continue;
        if (e.peer !== null) {
          const other = tok.num.minorFor(e.peerDecimals);
          if (other !== null && Math.abs(e.peer.amount) === other) continue;
        }
      }
      ok = false;
      break;
    }
    if (!ok) continue;

    hits.push({ tx: shown, countedIqd: counted, parts });
  }
  hits.sort(compareHits);
  return { hits, count: hits.length, netIqd: hits.reduce((s, h) => s + h.countedIqd, 0) };
}
