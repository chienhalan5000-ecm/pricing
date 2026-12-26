import assert from 'node:assert/strict';
import { test } from 'node:test';
import { secretFile, Service } from './support.ts';

const url = 'postgres://pricing_app:hunter2@127.0.0.1:9/pricing_db';
const good = { DATABASE_URL_FILE: secretFile(url) };

const cases: [name: string, problem: string, env: Record<string, string>][] = [
  ['DATABASE_URL_FILE', 'is missing', {}],
  ['DATABASE_URL_FILE', 'names no file', { DATABASE_URL_FILE: '/does/not/exist' }],
  ['DATABASE_URL_FILE', 'is an empty file', { DATABASE_URL_FILE: secretFile('') }],
  ['DATABASE_URL_FILE', 'holds no URL', { DATABASE_URL_FILE: secretFile('hunter2') }],
  ['DATABASE_URL_FILE', 'is for MySQL', { DATABASE_URL_FILE: secretFile('mysql://pricing_app:hunter2@db/pricing_db') }],
  ['IDENTITY_PUBLIC_KEY_FILE', 'holds no key', { ...good, IDENTITY_PUBLIC_KEY_FILE: secretFile('hunter2') }],
  ['APP_ENV', 'is unknown', { ...good, APP_ENV: 'staging' }],
  ['OTEL_SERVICE_NAME', 'is empty', { ...good, OTEL_SERVICE_NAME: '' }],
  ['OTEL_EXPORTER_OTLP_ENDPOINT', 'has no scheme', { ...good, OTEL_EXPORTER_OTLP_ENDPOINT: 'otel-collector:4318' }],
  ['PORT', 'is not a number', { ...good, PORT: 'http' }],
];

for (const [name, problem, env] of cases) {
  test(`stops when ${name} ${problem}`, async () => {
    const { code, output } = await Service.refuse(env);
    assert.equal(code, 1);
    const lines = output.split('\n').map((line) => JSON.parse(line) as { level: string; msg: string });
    assert.equal(lines.length, 1);
    assert.equal(lines[0]?.level, 'ERROR');
    assert.match(lines[0]?.msg ?? '', new RegExp(name));
    assert.doesNotMatch(output, /hunter2/);
  });
}
