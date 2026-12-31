import { execFileSync } from 'node:child_process';
import { TestDatabase } from '@chienhalan5000-ecm/nest-platform/testing/database';

/**
 * The outbox first, then the tables of this service, as the migrate image does.
 * pricing and catalog both have this file until ECM-64 moves it to nest-platform: do not copy it to a third repo.
 */
export function migrate(database: TestDatabase): void {
  execFileSync('sh', ['node_modules/@chienhalan5000-ecm/outbox/migrate.sh'], {
    env: { ...process.env, DATABASE_URL: database.url('migrate') }, // npm puts dbmate into the PATH
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  database.dbmate('migrate', '--strict');
}

export async function migratedDatabase(): Promise<TestDatabase> {
  const database = await TestDatabase.create({ migrated: false });
  migrate(database);
  return database;
}
