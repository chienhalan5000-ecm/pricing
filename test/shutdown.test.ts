import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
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
  const service = await Service.start({ DATABASE_URL_FILE: secretFile(database.url('app')) });
  const running = request(`${service.url}/dev/ping`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
  });
  const cut = once(running, 'error');
  running.write('{"id":'); // and never the rest
  await sleep(300);
  const start = performance.now();
  assert.equal(await service.stop(), 1);
  assert.ok(performance.now() - start < 10_000);
  await cut;
});
