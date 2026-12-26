import { drizzle } from 'drizzle-orm/expo-sqlite';
import { migrate } from 'drizzle-orm/expo-sqlite/migrator';
import { deleteDatabaseAsync, openDatabaseSync } from 'expo-sqlite';
import migrations from '../../drizzle/migrations';
import { type Db, exclusive } from './sqliteRepository';

const DB_NAME = 'budget2.db';

export async function openDeviceDatabase() {
  const client = openDatabaseSync(DB_NAME);
  try {
    // Overwrites what is deleted, so that the text of captured messages really leaves the file.
    client.execSync('PRAGMA secure_delete=ON');
  } catch {
    console.warn('Deleted data may stay in the database file for a while.');
  }
  const db = drizzle(client);
  // In turn: the widget's save task or the app may be writing through the same connection.
  await exclusive(db, () => migrate(db, migrations));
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
