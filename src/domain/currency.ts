export type CurrencyCode = 'IQD' | 'USD' | 'EUR' | 'GBP' | 'TRY' | 'AED';

export const CURRENCIES: Record<CurrencyCode, { decimals: number; symbol: string }> = {
  IQD: { decimals: 0, symbol: 'IQD' },
  USD: { decimals: 2, symbol: '$' },
  EUR: { decimals: 2, symbol: '€' },
  GBP: { decimals: 2, symbol: '£' },
  TRY: { decimals: 2, symbol: '₺' },
  AED: { decimals: 2, symbol: 'AED' },
};
