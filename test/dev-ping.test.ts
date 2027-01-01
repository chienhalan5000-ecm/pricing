import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import schema from '@chienhalan5000-ecm/contracts/events/pricing/pricing.dev.pinged.schema.json' with { type: 'json' };
import { Collector, secretFile, Service } from '@chienhalan5000-ecm/nest-platform/testing';
import type { TestDatabase } from '@chienhalan5000-ecm/nest-platform/testing/database';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { migratedDatabase } from './database.ts';

let database: TestDatabase;
let service: Service;
before(async () => {
  database = await migratedDatabase();
  service = await Service.start({ DATABASE_URL_FILE: secretFile(database.url('app')) });
});
after(async () => {
  await service.stop();
  await database.drop();
});

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
type OutboxRow = { event_id: string; type: string; version: string; payload: unknown; traceparent: string };

async function outbox(id: string): Promise<OutboxRow[]> {
  const { rows } = await database.admin.query<OutboxRow>('SELECT * FROM outbox WHERE aggregate_id = $1 ORDER BY id', [
    id,
  ]);
  return rows;
}

async function storedVersion(id: string): Promise<number> {
  const { rows } = await database.admin.query<{ version: string }>('SELECT version FROM dev_ping WHERE id = $1', [id]);
  return Number(rows[0]?.version ?? 0);
}

test('stores the row and its event', async () => {
  const id = crypto.randomUUID();
  for (const version of [1, 2]) {
    const response = await service.post('/dev/ping', { id }, { traceparent: `00-${TRACE}-00f067aa0ba902b7-01` });
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { id, version });
  }
  assert.equal(await storedVersion(id), 2);
  const events = await outbox(id);
  assert.deepEqual(
    events.map(({ type, version, payload }) => ({ type, version, payload })),
    [
      { type: 'pricing.dev.pinged', version: '1', payload: { id, version: 1 } },
      { type: 'pricing.dev.pinged', version: '2', payload: { id, version: 2 } },
    ],
  );
  assert.equal(new Set(events.map((event) => event.event_id)).size, 2);
  for (const event of events) assert.match(event.traceparent, new RegExp(`^00-${TRACE}-[0-9a-f]{16}-01$`));
});

test('sends the payload of the contract, and nothing that is not in it', async () => {
  const id = crypto.randomUUID();
  await service.post('/dev/ping', { id });
  const ajv = new Ajv2020();
  addFormats.default(ajv);
  // Consumers accept unknown fields. The publisher must not have any: it is a typo or data that nobody approved.
  const validate = ajv.compile({ ...schema, additionalProperties: false });
  const [event] = await outbox(id);
  assert.equal(event?.type, schema.title);
  assert.ok(validate(event.payload), ajv.errorsText(validate.errors));
});

test('stores the trace and span id of the request with its event', async () => {
  const collector = await Collector.start();
  const traced = await Service.start({
    DATABASE_URL_FILE: secretFile(database.url('app')),
    OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
  });
  const id = crypto.randomUUID();
  await traced.post('/dev/ping', { id }, { traceparent: `00-${TRACE}-00f067aa0ba902b7-01` });
  await traced.stop(); // sends the spans that are still in memory
  collector.stop();
  const request = collector.spans.find(({ name }) => name === 'POST /dev/ping');
  assert.equal((await outbox(id))[0]?.traceparent, `00-${TRACE}-${request?.spanId}-01`);
});

test('refuses a field that the client may not set', async () => {
  const id = crypto.randomUUID();
  assert.equal((await service.post('/dev/ping', { id, version: 7 })).status, 422);
  assert.equal(await storedVersion(id), 0);
});

test('uses one aggregate id however the client writes the uuid', async () => {
  const id = crypto.randomUUID();
  await service.post('/dev/ping', { id: id.toUpperCase() });
  await service.post('/dev/ping', { id });
  assert.deepEqual(
    (await outbox(id)).map(({ version }) => version),
    ['1', '2'],
  );
});

test('stores nothing when the event cannot be stored', async () => {
  const id = crypto.randomUUID();
  await service.post('/dev/ping', { id });
  await database.admin.query('ALTER TABLE outbox RENAME TO outbox_away');
  assert.equal((await service.post('/dev/ping', { id })).status, 500);
  await database.admin.query('ALTER TABLE outbox_away RENAME TO outbox');
  assert.equal(await storedVersion(id), 1);
});

test('gives parallel pings of one id versions without gaps, in outbox order', async () => {
  const id = crypto.randomUUID();
  const responses = await Promise.all(Array.from({ length: 300 }, () => service.post('/dev/ping', { id })));
  assert.ok(responses.every(({ status }) => status === 202));
  const answers = (await Promise.all(responses.map((response) => response.json()))) as { version: number }[];
  const expected = Array.from({ length: 300 }, (_, index) => index + 1);
  assert.deepEqual(
    answers.map(({ version }) => version).toSorted((a, b) => a - b),
    expected,
  );
  assert.deepEqual(
    (await outbox(id)).map(({ version }) => Number(version)),
    expected,
  );
});

test('does not exist in production', async () => {
  const production = await Service.start({ APP_ENV: 'production', DATABASE_URL_FILE: secretFile(database.url('app')) });
  assert.equal((await production.post('/dev/ping', { id: crypto.randomUUID() })).status, 404);
  await production.stop();
});
