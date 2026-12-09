import { drizzle } from 'drizzle-orm/expo-sqlite';
import { migrate } from 'drizzle-orm/expo-sqlite/migrator';
import { openDatabaseSync } from 'expo-sqlite';
import migrations from '../../drizzle/migrations';

export async function openDeviceDatabase() {
  const db = drizzle(openDatabaseSync('budget.db'));
  await migrate(db, migrations);
  return db;
}
