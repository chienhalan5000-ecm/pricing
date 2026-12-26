import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { secretFile, Service, TestDatabase } from './support.ts';

let database: TestDatabase;
let service: Service;
before(async () => {
  database = await TestDatabase.create();
  service = await Service.start({ DATABASE_URL_FILE: secretFile(database.url('app')) });
});
after(async () => {
  await service.stop();
  await database.drop();
});

type Problem = { type: string; title: string; status: number; detail?: string; errors?: string[]; trace_id: string };

async function problem(response: Response, status: number): Promise<Problem> {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('content-type'), 'application/problem+json');
  const body = (await response.json()) as Problem;
  assert.equal(body.status, status);
  assert.match(body.trace_id, /^[0-9a-f]{32}$/);
  return body;
}

const id = crypto.randomUUID();

test('refuses unknown and wrong fields and names them', async () => {
  const unknown = await problem(await service.post('/dev/ping', { id, version: 7 }), 422);
  assert.match(unknown.errors?.join() ?? '', /version/);
  const wrong = await problem(await service.post('/dev/ping', { id: 'x' }), 422);
  assert.match(wrong.errors?.join() ?? '', /^id: /);
  await problem(await service.post('/dev/ping', '[]'), 422);
});

test('refuses every body that is JSON but not a ping', async () => {
  for (const body of ['{}', '{"id":7}', '["x"]', 'null', '"x"', ''])
    await problem(await service.post('/dev/ping', body), 422);
  await problem(await fetch(`${service.url}/dev/ping`, { method: 'POST' }), 422);
  await problem(await service.post(`/dev/ping?id=${id}`, {}), 422);
});

test('answers 400 when the body is not JSON, whatever its content type says', async () => {
  const form = crypto.randomUUID();
  for (const type of ['application/json', 'application/x-www-form-urlencoded', 'text/plain']) {
    await problem(await service.post('/dev/ping', `id=${form}`, { 'content-type': type }), 400);
  }
  const { rowCount } = await database.admin.query('SELECT FROM dev_ping WHERE id = $1', [form]);
  assert.equal(rowCount, 0);
});

test('answers problem+json when the request does not reach a handler', async () => {
  await problem(await service.post('/dev/ping', '{"id":'), 400);
  await problem(await service.post('/dev/ping', { id: 'x'.repeat(200_000) }), 413);
  await problem(await fetch(`${service.url}/nothing`), 404);
  await problem(await fetch(`${service.url}/%zz`), 400);
});

test('refuses a query parameter that the route does not declare, on every route', async () => {
  const responses = [
    await service.post('/dev/ping?phone=0912345678', { id }),
    await fetch(`${service.url}/healthz?phone=0912345678`),
    await fetch(`${service.url}/readyz?phone=0912345678`),
  ];
  for (const response of responses) {
    assert.deepEqual((await problem(response, 422)).errors, ['phone: unknown query parameter']);
  }
});

test('keeps 500 for our own mistakes while the database answers', async () => {
  const large = crypto.randomUUID();
  await service.post('/dev/ping', { id: large });
  await database.admin.query('UPDATE dev_ping SET version = 9007199254740992 WHERE id = $1', [large]);
  await problem(await service.post('/dev/ping', { id: large }), 500); // the answer cannot be read
  await database.admin.query('ALTER TABLE dev_ping RENAME TO dev_ping_away');
  await problem(await service.post('/dev/ping', { id }), 500); // no such table
  await database.admin.query('ALTER TABLE dev_ping_away RENAME TO dev_ping');
  await database.admin.query('DELETE FROM dev_ping');
});

test('hides the cause of a failure from the client and logs it with the trace id', async () => {
  await database.admin.query('ALTER TABLE dev_ping ADD CONSTRAINT secret_rule CHECK (version < 0)');
  const body = await problem(await service.post('/dev/ping', { id }), 500);
  assert.deepEqual(Object.keys(body).toSorted(), ['status', 'title', 'trace_id', 'type']);

  const line = service.logs.find(({ level, trace_id }) => level === 'ERROR' && trace_id === body.trace_id);
  assert.match(JSON.stringify(line), /23514/); // the SQLSTATE of a check violation
  assert.match(line?.span_id ?? '', /^[0-9a-f]{16}$/);
  // PostgreSQL quotes column values in its error texts.
  assert.doesNotMatch(service.output.join(), new RegExp(id));
});
