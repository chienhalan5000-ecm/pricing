import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { secretFile, Service, TestDatabase } from './support.ts';

let database: TestDatabase;
before(async () => {
  database = await TestDatabase.create();
});
after(() => database.drop());

test('is healthy and ready with its database', async () => {
  const service = await Service.start({ DATABASE_URL_FILE: secretFile(database.url('app')) });
  for (const path of ['/healthz', '/readyz']) {
    const response = await fetch(service.url + path);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
  }
  await service.stop();
});

// Port 9 refuses at once. 192.0.2.1 is reserved for documentation: nothing ever answers, so only a timeout helps.
for (const host of ['127.0.0.1:9', '192.0.2.1']) {
  test(`is healthy but not ready while the database at ${host} does not answer`, async () => {
    const service = await Service.start({
      DATABASE_URL_FILE: secretFile(`postgres://pricing_app:x@${host}/pricing_db`),
    });
    assert.equal((await fetch(`${service.url}/healthz`)).status, 200);
    const start = performance.now();
    const response = await fetch(`${service.url}/readyz`);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('content-type'), 'application/problem+json');
    assert.ok(performance.now() - start < 2000);
    await service.stop();
  });
}

test('survives losing its database connections', async () => {
  const service = await Service.start({ DATABASE_URL_FILE: secretFile(database.url('app')) });
  assert.equal((await fetch(`${service.url}/readyz`)).status, 200);
  await database.admin.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'pricing_app' AND datname = current_database()`,
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal((await fetch(`${service.url}/readyz`)).status, 200);
  await service.stop();
});
