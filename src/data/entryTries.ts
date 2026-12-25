import { uuidv7 } from 'uuidv7';
import { scheduleIdFrom } from '../domain/schedule';
import type { BudgetSetting, ScheduledTransaction, Subtransaction, Transaction } from '../domain/types';
import type { Repository, TableName } from './repository';

// On the web every write of a save stands by itself, and one whose answer is lost can be there. So all that a new entry writes has the
// same ids at every try, and a try after a failed one first takes away what the entry, as it is now, has no use for. On the phone a save
// that fails has written nothing: there is nothing to take away.

const newIds = () => ({ payment: uuidv7(), peer: uuidv7(), fee: uuidv7(), schedule: uuidv7(), payee: uuidv7(), favourite: uuidv7() });
export type EntryIds = ReturnType<typeof newIds>;

/**
 * What an entry consists of: `payment` is also the leg of a transfer that the money leaves, `paymentSchedule` the schedule that begins
 * with the payment, `schedule` one that enters its first payment itself, and `parts` those of a split payment.
 */
export type Wanted = ('payment' | 'peer' | 'fee' | 'schedule' | 'paymentSchedule' | 'parts')[];

/** Takes away a schedule and what it entered, but not `kept`. False when there never was one. */
async function dropSchedule(repo: Repository, id: string, kept: string): Promise<boolean> {
  const s = await repo.getIncludingDeleted<ScheduledTransaction>('scheduled_transactions', id);
  if (!s) return false;
  if (!s.deleted) await repo.softDelete('scheduled_transactions', id);
  for (const t of await repo.list<Transaction>('transactions', { scheduleId: id })) if (t.id !== kept) await repo.softDelete('transactions', t.id);
  return true;
}

async function dropUnwanted(repo: Repository, ids: EntryIds, wanted: Wanted): Promise<void> {
  const rows = (['fee', 'peer', 'payment'] as const).filter((k) => !wanted.includes(k)).map((k) => ids[k]);
  const stored = await repo.existingIds('transactions', rows);
  for (const id of rows) if (stored.has(id)) await repo.softDelete('transactions', id);
  if (!wanted.includes('schedule')) await dropSchedule(repo, ids.schedule, ids.payment);
  if (!wanted.includes('paymentSchedule'))
    for (let n = 0; await dropSchedule(repo, scheduleIdFrom({ id: ids.payment, transferPeerId: null }, n), ids.payment); n++);
}

/** Parts of a payment that isn't a split count for nothing, so they can go last: a split is never without parts. */
async function dropParts(repo: Repository, transactionId: string): Promise<void> {
  for (const s of await repo.list<Subtransaction>('subtransactions', { transactionId })) await repo.softDelete('subtransactions', s.id);
}

/** Every column that can hold the id of a payee, a category or an account. */
const REFERENCES: Record<'payees' | 'categories' | 'accounts', [TableName, string][]> = {
  payees: [['transactions', 'payeeId'], ['scheduled_transactions', 'payeeId']],
  categories: [
    ['transactions', 'categoryId'],
    ['subtransactions', 'categoryId'],
    ['scheduled_transactions', 'categoryId'],
    ['assignments', 'categoryId'],
    ['payees', 'defaultCategoryId'],
  ],
  accounts: [
    ['transactions', 'accountId'],
    ['transactions', 'transferAccountId'],
    ['scheduled_transactions', 'accountId'],
    ['scheduled_transactions', 'transferAccountId'],
    ['transfer_shortcuts', 'fromAccountId'],
    ['transfer_shortcuts', 'toAccountId'],
  ],
};

/**
 * Takes away what this form added and nothing refers to. A read that fails ends it before that, so it stays. Settings (favourites, among
 * others) hold ids in their text. A photo belongs to a payment, and that is looked at itself.
 */
async function dropUnused(repo: Repository, table: keyof typeof REFERENCES, id: string): Promise<void> {
  if (!(await repo.get(table, id))) return;
  const [settings, ...rows] = await Promise.all([
    repo.list<BudgetSetting>('budget_settings'),
    ...REFERENCES[table].map(([from, column]) => repo.list<Record<string, unknown>>(from, { [column]: id })),
  ]);
  if (rows.some((r) => r.length) || settings.some((s) => s.key.includes(id) || s.value.includes(id))) return;
  await repo.softDelete(table, id);
}

/** What is left over by now does no harm, and the entry itself is saved: a failure here must not say otherwise. */
async function tidy(work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (e) {
    console.warn('Could not take away what an earlier try left:', e);
  }
}

/** The tries to save one new entry. */
export function createEntryTries(repo: Repository) {
  const ids = newIds();
  let isTried = false;
  let isRunning = false;
  let earlierPayees: string[] = [];
  return {
    /** For the try that runs. Read them in `write`: some are new for each try, and all after one that did everything. */
    ids,
    /**
     * `write` saves the entry. It is refused while another try runs: that one hasn't failed, and nothing of it may be taken away.
     * `isAgain`: an earlier try can have written some of it, or all.
     */
    async attempt<R>(wanted: Wanted, write: (isAgain: boolean) => Promise<R>): Promise<R> {
      if (isRunning) throw new Error('This entry is still being saved.');
      isRunning = true;
      try {
        const isAgain = isTried && repo.isPiecemeal === true;
        isTried = true;
        if (isAgain) {
          // One with the same name is found by its name; another name gets a payee of its own.
          earlierPayees.push(ids.payee);
          ids.payee = uuidv7();
          await dropUnwanted(repo, ids, wanted);
        }
        const saved = await write(isAgain);
        if (isAgain)
          await tidy(async () => {
            if (!wanted.includes('parts')) await dropParts(repo, ids.payment);
            for (const id of earlierPayees) await dropUnused(repo, 'payees', id);
          });
        isTried = false;
        earlierPayees = [];
        Object.assign(ids, newIds());
        return saved;
      } finally {
        isRunning = false;
      }
    },
  };
}
export type EntryTries = ReturnType<typeof createEntryTries>;

/** The same for a person who is added. `add` creates them with the id that it gets, or finds them by name; it returns the id. */
export function createPersonTries(repo: Repository) {
  let id = uuidv7();
  let isTried = false;
  const earlier: string[] = [];
  return async (add: (id: string) => Promise<string>): Promise<string> => {
    if (isTried && repo.isPiecemeal) {
      earlier.push(id);
      id = uuidv7();
    }
    isTried = true;
    const added = await add(id);
    if (earlier.length)
      await tidy(async () => {
        // A "Lent to" category or an "I owe" account.
        for (const old of earlier)
          if (old !== added) for (const table of ['categories', 'accounts'] as const) await dropUnused(repo, table, old);
      });
    return added;
  };
}
