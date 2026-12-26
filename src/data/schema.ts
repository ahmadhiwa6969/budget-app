import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { getTableColumns, sql } from 'drizzle-orm';
import type { CaptureAction, CaptureCurrency, CheckReason, ItemStatus, Reading } from '../domain/capture/types';
import type { ScheduleRule, Target } from '../domain/types';

const base = {
  id: text('id').primaryKey(),
  budgetId: text('budget_id').notNull(),
  updatedAt: text('updated_at').notNull(),
  deleted: integer('deleted', { mode: 'boolean' }).notNull().default(false),
};

export const budgets = sqliteTable('budgets', {
  ...base,
  name: text('name').notNull(),
  baseCurrency: text('base_currency', { enum: ['IQD'] }).notNull().default('IQD'),
});

export const accounts = sqliteTable('accounts', {
  ...base,
  name: text('name').notNull(),
  type: text('type', { enum: ['cash', 'card', 'wallet', 'liability'] }).notNull(),
  currency: text('currency', { enum: ['IQD', 'USD', 'EUR', 'GBP', 'TRY', 'AED'] }).notNull(),
  closed: integer('closed', { mode: 'boolean' }).notNull().default(false),
  sort: integer('sort').notNull().default(0),
  icon: text('icon'),
});

export const categoryGroups = sqliteTable('category_groups', {
  ...base,
  name: text('name').notNull(),
  sort: integer('sort').notNull().default(0),
  hidden: integer('hidden', { mode: 'boolean' }).notNull().default(false),
});

export const categories = sqliteTable('categories', {
  ...base,
  groupId: text('group_id').notNull(),
  name: text('name').notNull(),
  sort: integer('sort').notNull().default(0),
  hidden: integer('hidden', { mode: 'boolean' }).notNull().default(false),
  icon: text('icon'),
  color: text('color'),
  systemKey: text('system_key', { enum: ['rta', 'bank_fees', 'fx_rate_change'] }),
  target: text('target', { mode: 'json' }).$type<Target>(),
});

export const payees = sqliteTable('payees', {
  ...base,
  name: text('name').notNull(),
  defaultCategoryId: text('default_category_id'),
});

export const scheduledTransactions = sqliteTable('scheduled_transactions', {
  ...base,
  accountId: text('account_id').notNull(),
  transferAccountId: text('transfer_account_id'),
  categoryId: text('category_id'),
  payeeId: text('payee_id'),
  name: text('name'),
  amount: integer('amount').notNull(),
  rule: text('rule', { mode: 'json' }).$type<ScheduleRule>().notNull(),
  anchorDay: integer('anchor_day').notNull(),
  startDate: text('start_date').notNull(),
  endDate: text('end_date'),
  maxCount: integer('max_count'),
  enteredCount: integer('entered_count').notNull().default(0),
  nextDate: text('next_date'),
  remind: integer('remind', { mode: 'boolean' }).notNull().default(false),
});

export const transactions = sqliteTable(
  'transactions',
  {
    ...base,
    accountId: text('account_id').notNull(),
    date: text('date').notNull(),
    time: text('time'),
    amount: integer('amount').notNull(),
    amountIqd: integer('amount_iqd').notNull(),
    rateMilli: integer('rate_milli').notNull().default(1000),
    payeeId: text('payee_id'),
    categoryId: text('category_id'),
    name: text('name'),
    kind: text('kind', { enum: ['normal', 'transfer', 'adjustment', 'revaluation', 'split'] })
      .notNull()
      .default('normal'),
    transferPeerId: text('transfer_peer_id'),
    transferAccountId: text('transfer_account_id'),
    cleared: text('cleared', { enum: ['uncleared', 'cleared', 'reconciled'] })
      .notNull()
      .default('uncleared'),
    approved: integer('approved', { mode: 'boolean' }).notNull().default(true),
    categorySource: text('category_source', { enum: ['manual', 'learned', 'captured'] })
      .notNull()
      .default('manual'),
    flag: text('flag'),
    scheduleId: text('schedule_id'),
  },
  (t) => [index('transactions_account_date_idx').on(t.accountId, t.date)],
);

export const subtransactions = sqliteTable(
  'subtransactions',
  {
    ...base,
    transactionId: text('transaction_id').notNull(),
    categoryId: text('category_id').notNull(),
    amount: integer('amount').notNull(),
    amountIqd: integer('amount_iqd').notNull(),
    name: text('name'),
  },
  (t) => [index('subtransactions_txn_idx').on(t.transactionId)],
);

export const assignments = sqliteTable(
  'assignments',
  {
    ...base,
    categoryId: text('category_id').notNull(),
    month: text('month').notNull(),
    amountIqd: integer('amount_iqd').notNull(),
  },
  (t) => [
    uniqueIndex('assignments_category_month_uq')
      .on(t.categoryId, t.month)
      .where(sql`deleted = 0`),
  ],
);

export const transferShortcuts = sqliteTable('transfer_shortcuts', {
  ...base,
  name: text('name').notNull(),
  fromAccountId: text('from_account_id').notNull(),
  toAccountId: text('to_account_id').notNull(),
  amount: integer('amount'),
  fee: integer('fee'),
});

export const rates = sqliteTable('rates', {
  ...base,
  currency: text('currency', { enum: ['IQD', 'USD', 'EUR', 'GBP', 'TRY', 'AED'] }).notNull(),
  rateMilli: integer('rate_milli').notNull(),
  source: text('source', { enum: ['live', 'manual'] }).notNull(),
  effectiveAt: text('effective_at').notNull(),
  cleared: integer('cleared', { mode: 'boolean' }).notNull().default(false),
});

export const budgetSettings = sqliteTable('budget_settings', {
  ...base,
  key: text('key').notNull(),
  value: text('value').notNull(),
});

// Local-only tables (not synced, not TableName members).
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const outbox = sqliteTable(
  'outbox',
  {
    tableName: text('table_name').notNull(),
    rowId: text('row_id').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.tableName, t.rowId] })],
);

// Payment capture. Local only, and private: these must NEVER join `tables`, `TableName`, SYNC_ORDER or EXPORT_TABLES,
// because `capture_items` holds the text of the owner's messages. Read and written only through captureStore.ts.
export const captureApps = sqliteTable('capture_apps', {
  pkg: text('pkg').primaryKey(),
  label: text('label').notNull(),
  iqdAccountId: text('iqd_account_id'),
  usdAccountId: text('usd_account_id'),
});

export const captureItems = sqliteTable('capture_items', {
  id: text('id').primaryKey(),
  pkg: text('pkg').notNull(),
  /** Epoch milliseconds. */
  postedAt: integer('posted_at').notNull(),
  text: text('text'),
  status: text('status').$type<ItemStatus>().notNull(),
  reason: text('reason').$type<CheckReason>(),
  detail: text('detail'),
  signedAmount: integer('signed_amount'),
  currency: text('currency').$type<CaptureCurrency>(),
  transactionId: text('transaction_id'),
  keepBoth: integer('keep_both', { mode: 'boolean' }).notNull().default(false),
});

export const captureRules = sqliteTable(
  'capture_rules',
  {
    id: text('id').primaryKey(),
    pkg: text('pkg').notNull(),
    shape: text('shape').notNull(),
    action: text('action').$type<CaptureAction>().notNull(),
    amountIndex: integer('amount_index').notNull(),
    currency: text('currency').$type<CaptureCurrency>().notNull(),
    reading: text('reading').$type<Reading>().notNull(),
    payeeId: text('payee_id'),
    otherAccountId: text('other_account_id'),
  },
  (t) => [uniqueIndex('capture_rules_pkg_shape_uq').on(t.pkg, t.shape)],
);

export const captureNames = sqliteTable('capture_names', {
  key: text('key').primaryKey(),
  payeeId: text('payee_id').notNull(),
});

export const tables = {
  budgets,
  accounts,
  category_groups: categoryGroups,
  categories,
  payees,
  scheduled_transactions: scheduledTransactions,
  transactions,
  subtransactions,
  assignments,
  transfer_shortcuts: transferShortcuts,
  rates,
  budget_settings: budgetSettings,
} as const;

type Defaults = Record<string, unknown>;
const defaults = new Map<keyof typeof tables, Defaults>();
/** What a column has that a new row doesn't give: its default, else null. As SQLite does it. */
export function defaultsOf(table: keyof typeof tables): Defaults {
  let d = defaults.get(table);
  if (!d) {
    d = {};
    for (const [key, col] of Object.entries(getTableColumns(tables[table]))) d[key] = col.hasDefault ? col.default : null;
    defaults.set(table, d);
  }
  return d;
}
