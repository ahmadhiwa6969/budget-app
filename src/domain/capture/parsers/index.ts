import type { Guess } from '../types';

export type AppParser = {
  id: string;
  packages: string[];
  /** File in tests/fixtures/capture. */
  fixture: string;
  parse(text: string): Guess | null;
};

/**
 * Empty until there is a real message to write a parser from. A test refuses a parser whose fixture has no sample
 * from the user.
 */
export const APP_PARSERS: AppParser[] = [];
