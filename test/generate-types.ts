// Writes src/database.types.ts from the real result of the migrations. Run it after every change in db/migrations.
import { execFileSync } from 'node:child_process';
import { TestDatabase } from '@chienhalan5000-ecm/nest-platform/testing/database';

const database = await TestDatabase.create();
try {
  execFileSync('node_modules/.bin/kysely-codegen', ['--url', database.url('migrate')], { stdio: 'inherit' });
} finally {
  await database.drop();
}
