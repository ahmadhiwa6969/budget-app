import React, { createContext, useContext } from 'react';

export type TipStore = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
};

function memoryStore(): TipStore {
  const m = new Map<string, string>();
  return {
    get: async (k) => m.get(k) ?? null,
    set: async (k, v) => {
      m.set(k, v);
    },
  };
}

const fallback = memoryStore();
const Ctx = createContext<TipStore>(fallback);

export function TipStoreProvider({ store, children }: { store: TipStore; children: React.ReactNode }) {
  return <Ctx.Provider value={store}>{children}</Ctx.Provider>;
}

export function useTipStore(): TipStore {
  return useContext(Ctx);
}
