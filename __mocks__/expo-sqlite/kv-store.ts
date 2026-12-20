// Jest's stand-in for expo-sqlite/kv-store (applies to every test, like ../expo-notifications.ts):
// the real store needs the native SQLite module. An in-memory map, fresh for each test file.
const items = new Map<string, string>();

const Storage = {
  getItemSync: (key: string): string | null => items.get(key) ?? null,
  setItemSync: (key: string, value: string): void => {
    items.set(key, value);
  },
  removeItemSync: (key: string): void => {
    items.delete(key);
  },
  clearSync: (): void => items.clear(),
};

export default Storage;
