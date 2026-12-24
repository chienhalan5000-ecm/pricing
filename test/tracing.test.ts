import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Collector, secretFile, Service, TestDatabase } from './support.ts';

let database: TestDatabase;
let collector: Collector;
before(async () => {
  database = await TestDatabase.create();
  collector = await Collector.start();
});
after(async () => {
  collector.stop();
  await database.drop();
});

test('sends one trace with the request and its queries, and stores its id with the event', async () => {
  const service = await Service.start({
    DATABASE_URL_FILE: secretFile(database.url('app')),
    OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
  });
  await fetch(`${service.url}/healthz`);
  await fetch(`${service.url}/readyz`);
  const id = crypto.randomUUID();
  await service.post('/dev/ping', { id }, { 'user-agent': 'someone' });
  await service.stop(); // sends the spans that are still in memory

  const request = collector.spans.find(({ scope }) => scope === '@opentelemetry/instrumentation-http');
  assert.ok(request, 'no http span');
  assert.equal(request.name, 'POST /dev/ping');
  assert.equal(request.attributes['http.request.method'], 'POST');
  assert.equal(request.attributes['http.route'], '/dev/ping');
  assert.equal(request.attributes['http.response.status_code'], 202);

  const names = collector.spans.map(({ name }) => name);
  assert.ok(names.filter((name) => name.startsWith('pg.query:INSERT')).length === 2, names.join());
  // Health checks leave no trace, so everything belongs to the one request.
  assert.deepEqual([...new Set(collector.spans.map(({ traceId }) => traceId))], [request.traceId]);

  const { rows } = await database.admin.query<{ traceparent: string }>('SELECT traceparent FROM outbox');
  assert.equal(rows[0]?.traceparent, `00-${request.traceId}-${request.spanId}-01`);

  const everything = JSON.stringify(collector.spans);
  for (const personal of ['someone', '127.0.0.1","client', id]) {
    assert.ok(!everything.includes(personal), `${personal} is in a span`);
  }
  assert.equal(request.attributes['client.address'], undefined);
});

test('keeps a query string out of traces and logs, also when it is refused', async () => {
  const service = await Service.start({
    DATABASE_URL_FILE: secretFile(database.url('app')),
    OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
  });
  const seen = collector.spans.length;
  assert.equal((await service.post('/dev/ping?phone=0912345678', { id: crypto.randomUUID() })).status, 422);
  assert.equal((await fetch(`${service.url}/nothing?phone=0912345678`)).status, 404);
  await service.stop();
  assert.equal(collector.spans.length - seen, 2);
  assert.doesNotMatch(JSON.stringify(collector.spans) + service.output.join(), /0912345678/);
});
