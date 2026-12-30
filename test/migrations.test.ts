import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { connect, TestDatabase } from '@chienhalan5000-ecm/nest-platform/testing/database';
import { migrate } from './database.ts';

let database: TestDatabase;
before(async () => {
  database = await TestDatabase.create({ migrated: false });
});
after(() => database.drop());

async function tables(): Promise<string[]> {
  const { rows } = await database.admin.query<{ name: string }>(
    `SELECT relname AS name FROM pg_class
     WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND NOT relispartition ORDER BY 1`,
  );
  return rows.map(({ name }) => name);
}

test('migrates up, down and up again', async () => {
  const all = ['dev_ping', 'outbox', 'outbox_migrations', 'schema_migrations'];
  migrate(database);
  assert.deepEqual(await tables(), all);
  for (const _ of readdirSync('db/migrations')) database.dbmate('rollback');
  assert.deepEqual(await tables(), ['outbox', 'outbox_migrations', 'schema_migrations']);
  const functions = await database.admin.query(
    `SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace`,
  );
  assert.deepEqual(functions.rows, [{ proname: 'outbox_maintain' }]);
  migrate(database);
  assert.deepEqual(await tables(), all);
});

test('gives the app role no more than it needs', async () => {
  const app = await connect(database.url('app'));
  for (const statement of [
    'DELETE FROM schema_migrations',
    `INSERT INTO schema_migrations VALUES ('1')`,
    'SELECT * FROM outbox_migrations',
    `INSERT INTO outbox_migrations VALUES ('1')`,
    'SELECT * FROM outbox',
    'DELETE FROM outbox',
    'CREATE TABLE mine (id int)',
  ]) {
    await assert.rejects(app.query(statement), { code: '42501' }, statement);
  }
  await app.end();
});

test('src/database.types.ts matches the migrations (npm run db:types)', () => {
  execFileSync('node_modules/.bin/kysely-codegen', ['--url', database.url('migrate'), '--verify'], { stdio: 'pipe' });
});
