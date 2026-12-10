import type { Href } from 'expo-router';
import type { Transaction } from '../../domain/types';
import { useServices } from '../data';

/** Opens a transaction in the add screen's edit mode (that route is built by the add-transaction task). */
export const editHref = (id: string) => ({ pathname: '/add', params: { id } }) as unknown as Href;

/** Toggles a row uncleared ↔ cleared; reconciled rows stay locked. */
export function useToggleCleared() {
  const services = useServices();
  return (t: Transaction) => {
    if (t.cleared === 'reconciled') return;
    services
      .updateTransaction(t.id, { cleared: t.cleared === 'cleared' ? 'uncleared' : 'cleared' })
      .catch((e) => console.warn('Could not change cleared state:', e));
  };
}
