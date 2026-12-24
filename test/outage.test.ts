import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { Proxy, secretFile, Service, TestDatabase } from './support.ts';

// The tests load the built class: Node.js cannot run the decorators in src.
const built = new URL('../dist/database.module.js', import.meta.url).href;
const { Database } = (await import(built)) as typeof import('../src/database.module.ts');

let database: TestDatabase;
let proxy: Proxy;
before(async () => {
  database = await TestDatabase.create();
  proxy = await Proxy.start();
});
afterEach(() => proxy.thaw());
after(async () => {
  proxy.stop();
  await database.drop();
});

/** What another session sees. */
async function stored(id: string): Promise<{ version: number; events: number }> {
  const { rows } = await database.admin.query<{ version: number; events: number }>(
    `SELECT coalesce((SELECT version FROM dev_ping WHERE id = $1), 0)::int AS version,
            (SELECT count(*) FROM outbox WHERE aggregate_id = $1::text)::int AS events`,
    [id],
  );
  return rows[0]!;
}

async function unavailable(response: Response): Promise<void> {
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('content-type'), 'application/problem+json');
  const { detail } = (await response.json()) as { detail: string };
  assert.match(detail, /^The database does not answer/);
}

test('a write reported as done is stored, also after BEGIN was sent to a frozen database', async () => {
  const client = new Database(proxy.url(database.url('app')));
  const id = crypto.randomUUID();
  await client.selectFrom('dev_ping').selectAll().execute(); // leaves an idle connection in the pool
  proxy.freeze();
  await assert.rejects(client.transaction().execute(() => assert.fail('BEGIN had no answer')));

  const write = client.insertInto('dev_ping').values({ id, version: 1 }).returning('id').execute();
  proxy.thaw();
  assert.deepEqual(await write, [{ id }]);
  assert.equal((await stored(id)).version, 1);
  await client.destroy();
});

test('answers 503 while the database is frozen, and works again without a restart', async () => {
  const service = await Service.start({ DATABASE_URL_FILE: secretFile(proxy.url(database.url('app'))) });
  const id = crypto.randomUUID();
  await service.post('/dev/ping', { id });
  proxy.freeze();
  // One ping uses the open connection, the others wait for a new one.
  for (const response of await Promise.all([1, 2, 3].map(() => service.post('/dev/ping', { id })))) {
    await unavailable(response);
  }
  proxy.thaw();
  assert.equal((await service.post('/dev/ping', { id })).status, 202);
  const { version, events } = await stored(id);
  assert.equal(version, events);
  await service.stop();
});

test('answers 503 when COMMIT gets no answer, stores all or nothing, and the caller can repeat', async () => {
  const service = await Service.start({ DATABASE_URL_FILE: secretFile(proxy.url(database.url('app'))) });
  const id = crypto.randomUUID();
  proxy.freezeAt('commit');
  const start = performance.now();
  await unavailable(await service.post('/dev/ping', { id }));
  assert.ok(performance.now() - start < 7000); // one timeout, not a second one for ROLLBACK
  proxy.thaw();

  const again = await service.post('/dev/ping', { id });
  assert.equal(again.status, 202);
  const { version } = (await again.json()) as { version: number };
  assert.deepEqual(await stored(id), { version, events: version });
  await service.stop();
});

test('answers 503 and keeps running when the database ends the connection of a running request', async () => {
  const service = await Service.start({ DATABASE_URL_FILE: secretFile(database.url('app')) });
  const id = crypto.randomUUID();
  await service.post('/dev/ping', { id });
  await database.admin.query('BEGIN');
  await database.admin.query('SELECT FROM dev_ping WHERE id = $1 FOR UPDATE', [id]); // makes the next ping wait
  const running = service.post('/dev/ping', { id });
  await new Promise((resolve) => setTimeout(resolve, 300));
  await database.admin.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'pricing_app' AND datname = current_database()`,
  );
  await database.admin.query('COMMIT');
  await unavailable(await running);
  await service.stop();
});

for (const host of ['127.0.0.1:9', '192.0.2.1']) {
  test(`answers 503 when the database at ${host} cannot be reached`, async () => {
    const service = await Service.start({
      DATABASE_URL_FILE: secretFile(`postgres://pricing_app:not-a-secret@${host}/pricing_db`),
    });
    await unavailable(await service.post('/dev/ping', { id: crypto.randomUUID() }));
    await service.stop();
  });
}
