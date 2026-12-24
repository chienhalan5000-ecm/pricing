import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { secretFile, Service, TestDatabase } from './support.ts';

let database: TestDatabase;
before(async () => {
  database = await TestDatabase.create();
});
after(() => database.drop());

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('finishes the running request on SIGTERM and takes no new one', async () => {
  const service = await Service.start({ DATABASE_URL_FILE: secretFile(database.url('app')) });
  const id = crypto.randomUUID();
  await service.post('/dev/ping', { id });

  await database.admin.query('BEGIN');
  await database.admin.query('SELECT FROM dev_ping WHERE id = $1 FOR UPDATE', [id]); // makes the next ping wait
  const running = service.post('/dev/ping', { id });
  await sleep(300);
  const start = performance.now();
  const stopped = service.stop();
  await sleep(300);
  await assert.rejects(fetch(`${service.url}/healthz`));
  await database.admin.query('COMMIT');

  assert.deepEqual(await (await running).json(), { id, version: 2 });
  assert.equal(await stopped, 0);
  assert.ok(performance.now() - start < 3000);
});

test('stops within 10 seconds even when a request hangs', async () => {
  await database.admin.query(`ALTER ROLE pricing_app IN DATABASE ${database.name} SET statement_timeout = '1min'`);
  const service = await Service.start({ DATABASE_URL_FILE: secretFile(database.url('app')) });
  const id = crypto.randomUUID();
  await service.post('/dev/ping', { id });
  await database.admin.query('BEGIN');
  await database.admin.query('SELECT FROM dev_ping WHERE id = $1 FOR UPDATE', [id]);
  const running = service.post('/dev/ping', { id }).catch(() => 'cut');
  await sleep(300);
  const start = performance.now();
  assert.equal(await service.stop(), 1);
  assert.ok(performance.now() - start < 10_000);
  assert.equal(await running, 'cut');
  await database.admin.query('ROLLBACK');
});
