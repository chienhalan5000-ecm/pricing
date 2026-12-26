import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { after, before, test } from 'node:test';
import { Collector, HungCollector, secretFile, Service, TestDatabase } from './support.ts';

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

/** Starts a service and leaves more traces waiting than one export takes (512 spans). A ping makes 6 spans. */
async function serviceWithTraces(collector: { url: string }): Promise<Service> {
  const service = await Service.start({
    DATABASE_URL_FILE: secretFile(database.url('app')),
    OTEL_EXPORTER_OTLP_ENDPOINT: collector.url,
  });
  for (let i = 0; i < 300; i++) {
    assert.equal((await service.post('/dev/ping', { id: crypto.randomUUID() })).status, 202);
  }
  return service;
}

for (const [name, connections] of [
  ['takes the connection but never answers', 'taken'],
  ['does not even take the connection', 'ignored'],
] as const) {
  test(`stops in time when the trace collector ${name}`, async () => {
    const collector = await HungCollector.start(connections);
    const service = await serviceWithTraces(collector);
    const start = performance.now();
    assert.equal(await service.stop(), 0);
    const took = performance.now() - start;
    assert.ok(took < 3000, `took ${took} ms`);
    assert.ok(!service.logs.some(({ level }) => level === 'ERROR'), service.output.join('\n'));
    await collector.stop();
  });
}

test('sends every waiting trace before it stops', async () => {
  const collector = await Collector.start();
  const service = await serviceWithTraces(collector);
  collector.answersAfter = 1000; // slow, but it works
  assert.equal(await service.stop(), 0);
  assert.ok(!service.output.some((line) => line.includes('not sent in time')), 'did not wait for the collector');
  assert.equal(collector.spans.filter(({ name }) => name === 'POST /dev/ping').length, 300);
  collector.stop();
});
