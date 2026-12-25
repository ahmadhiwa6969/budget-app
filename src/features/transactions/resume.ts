import type { DraftForm, PaymentDraft } from '../../domain/draft';
import type { QuickAddData } from './useQuickAddDefaults';

/**
 * The unfinished payment as the form can be filled in with it now. Accounts, categories and payees that are gone are left empty. An
 * amount belongs to the currency of its account: without that account it is still shown in it, and goes when another currency is chosen.
 */
export function fitDraft(d: PaymentDraft, data: Pick<QuickAddData, 'accounts' | 'categories' | 'payees'>): PaymentDraft {
  const account = (id: string | null) =>
    id !== null && data.accounts.some((a) => a.id === id && !a.closed && a.currency === d.currencies[id]) ? id : null;
  const category = (id: string | null) => (id !== null && data.categories.some((c) => c.id === id && !c.deleted) ? id : null);

  /** The account whose currency the amount is in, before and now. */
  const filled = (form: DraftForm, before: string | null, now: string | null): PaymentDraft => {
    const isLost = before !== null && now === null;
    return { ...d, form, ...(isLost && { filledIn: d.currency, emptyCurrency: d.currency }) };
  };
  const { form: f } = d;
  switch (f.kind) {
    case 'entry': {
      const accountId = account(f.accountId);
      const categoryId = category(f.categoryId);
      const form = {
        ...f,
        accountId,
        categoryId,
        explicit: f.explicit && categoryId !== null,
        // By its name of today, or a second payee would be made.
        payee: f.payeeId === null ? f.payee : (data.payees.find((p) => p.id === f.payeeId)?.name ?? ''),
        rateText: accountId === null ? null : f.rateText,
        splits: f.splits && f.splits.map((p) => ({ ...p, categoryId: category(p.categoryId) })),
      };
      return filled(form, f.accountId, accountId);
    }
    case 'transfer': {
      const [fromId, toId] = [account(f.fromId), account(f.toId)];
      const form = { ...f, fromId, toId, categoryId: category(f.categoryId), fee: fromId === null ? '' : f.fee, received: toId === null ? '' : f.received };
      return filled(form, f.fromId, fromId);
    }
    case 'loan': {
      const [accountId, iOwe] = [account(f.accountId), account(f.iOwe)];
      const isWhole = accountId !== null && iOwe !== null;
      const form = {
        ...f,
        accountId,
        iOwe,
        owesMe: category(f.owesMe),
        categoryId: category(f.categoryId),
        received: isWhole ? f.received : '',
        rateText: accountId === null ? null : f.rateText,
      };
      return f.loan === 'borrowed' && f.iOwe !== null ? filled(form, f.iOwe, iOwe) : filled(form, f.accountId, accountId);
    }
  }
}
