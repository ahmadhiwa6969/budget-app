import { drizzle } from 'drizzle-orm/expo-sqlite';
import { migrate } from 'drizzle-orm/expo-sqlite/migrator';
import { deleteDatabaseAsync, openDatabaseSync } from 'expo-sqlite';
import migrations from '../../drizzle/migrations';
import type { Db } from './sqliteRepository';

const DB_NAME = 'budget.db';

export async function openDeviceDatabase() {
  const db = drizzle(openDatabaseSync(DB_NAME));
  await migrate(db, migrations);
  return db;
}

/** Close the device database and delete its file (sign-out / account switch). */
export async function deleteDeviceDatabase(db: Awaited<ReturnType<typeof openDeviceDatabase>>) {
  try {
    await db.$client.closeAsync();
  } catch {
    // Already closed (an earlier attempt failed after closing): go on and delete the file.
  }
  await deleteDatabaseAsync(DB_NAME);
}

/** How the session opens and destroys the device DB (injectable for tests). */
export type DeviceDbDriver = { open(): Promise<Db>; destroy(db: Db): Promise<void> };

export const deviceDbDriver: DeviceDbDriver = {
  open: openDeviceDatabase,
  destroy: (db) => deleteDeviceDatabase(db as Awaited<ReturnType<typeof openDeviceDatabase>>),
};
