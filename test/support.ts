// Tests run the built service as its own process against a real PostgreSQL, the way production does.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { type AddressInfo, connect as connectTo, createServer as createTcpServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Worker } from 'node:worker_threads';
import { Client } from 'pg';

type Role = 'migrate' | 'app' | 'relay';

const superuser = process.env['TEST_DATABASE_URL'];
if (!superuser) throw new Error('TEST_DATABASE_URL is missing: a superuser of a throwaway PostgreSQL, see README.md');
const directory = mkdtempSync(join(tmpdir(), 'pricing-test-'));
const PASSWORD = 'not-a-secret-only-for-tests';

export function secretFile(content: string): string {
  const path = join(directory, crypto.randomUUID());
  writeFileSync(path, content);
  return path;
}

const identity = generateKeyPairSync('ed25519');
const identityKey = secretFile(identity.publicKey.export({ type: 'spki', format: 'pem' }));

/** The header that `identity` would make the caller send. */
export function as(claims: Record<string, unknown>): { authorization: string } {
  const token = [{ alg: 'EdDSA' }, { iss: 'identity', aud: 'pricing', exp: Date.now() / 1000 + 300, ...claims }]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.');
  return {
    authorization: `Bearer ${token}.${sign(null, Buffer.from(token), identity.privateKey).toString('base64url')}`,
  };
}

export async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  client.on('error', () => {}); // dropping the database at the end closes it
  await client.connect();
  return client;
}

async function createRoles(root: Client): Promise<void> {
  await root.query('SELECT pg_advisory_lock(1)'); // test files run at the same time and roles are shared
  for (const role of ['pricing_migrate', 'pricing_app', 'pricing_relay']) {
    const { rowCount } = await root.query('SELECT FROM pg_roles WHERE rolname = $1', [role]);
    if (!rowCount) await root.query(`CREATE ROLE ${role} LOGIN`);
    await root.query(`ALTER ROLE ${role} PASSWORD '${PASSWORD}'`);
  }
  await root.query(`ALTER ROLE pricing_app SET statement_timeout = '5s'`);
  await root.query('SELECT pg_advisory_unlock(1)');
}

export class TestDatabase {
  readonly name = `test_${crypto.randomUUID().replaceAll('-', '')}`;
  admin!: Client;

  static async create({ migrated = true } = {}): Promise<TestDatabase> {
    const database = new TestDatabase();
    const root = await connect(superuser!);
    await createRoles(root);
    await root.query(`CREATE DATABASE ${database.name}`);
    await root.end();
    database.admin = await connect(database.url());
    await database.admin.query(readFileSync('test/database.sql', 'utf8'));
    if (migrated) database.dbmate('migrate', '--strict');
    return database;
  }

  url(role?: Role): string {
    const url = new URL(superuser!);
    url.pathname = this.name;
    url.searchParams.set('sslmode', 'disable');
    if (role) {
      url.username = `pricing_${role}`;
      url.password = PASSWORD;
    }
    return url.href;
  }

  dbmate(...command: string[]): void {
    execFileSync('node_modules/.bin/dbmate', ['--no-dump-schema', '--migration-lock', ...command], {
      env: { ...process.env, DATABASE_URL: this.url('migrate') },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
  }

  async drop(): Promise<void> {
    await this.admin.end();
    const root = await connect(superuser!);
    await root.query(`DROP DATABASE ${this.name} WITH (FORCE)`);
    await root.end();
  }
}

/**
 * Stands between the service and PostgreSQL and behaves like a paused server: connections stay open and accept what is
 * sent, and nothing answers. `thaw()` delivers everything in the order it was sent, as the kernel does for PostgreSQL.
 */
export class Proxy {
  #held: (() => void)[] | null = null;
  #trigger: string | null = null;
  readonly #target = new URL(superuser!);
  readonly #server = createTcpServer((client) => {
    const server = connectTo(Number(this.#target.port || 5432), this.#target.hostname);
    client.on('data', (data) => {
      if (this.#trigger && data.includes(this.#trigger)) this.freeze();
      this.#pass(() => server.write(data));
    });
    server.on('data', (data) => this.#pass(() => client.write(data)));
    client.on('close', () => this.#pass(() => server.end()));
    server.on('close', () => this.#pass(() => client.destroy()));
    for (const socket of [client, server]) socket.on('error', () => {}); // 'close' follows
  });

  static async start(): Promise<Proxy> {
    const proxy = new Proxy();
    proxy.#server.listen(0, '127.0.0.1');
    await once(proxy.#server, 'listening');
    return proxy;
  }

  #pass(action: () => void): void {
    if (this.#held) this.#held.push(action);
    else action();
  }

  /** The same database, reached through this proxy. */
  url(url: string): string {
    const through = new URL(url);
    through.host = `127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    return through.href;
  }

  freeze(): void {
    this.#held ??= [];
  }

  /** Freezes as soon as the service sends this text; the text itself is held back too. */
  freezeAt(text: string): void {
    this.#trigger = text;
  }

  thaw(): void {
    const held = this.#held ?? [];
    this.#held = null;
    this.#trigger = null;
    for (const action of held) action();
  }

  stop(): void {
    this.thaw();
    this.#server.close();
  }
}

export type LogLine = { time: string; level: string; msg: string; trace_id?: string; span_id?: string };

export class Service {
  readonly output: string[] = [];
  readonly child: ChildProcess;
  readonly exited: Promise<number | null>;
  url = '';

  constructor(env: Record<string, string>) {
    this.child = spawn(process.execPath, ['dist/main.js'], {
      env: {
        APP_ENV: 'dev',
        IDENTITY_PUBLIC_KEY_FILE: identityKey,
        PORT: '0',
        OTEL_SERVICE_NAME: 'pricing',
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9', // nothing listens there: tests run without a collector
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    process.on('exit', () => this.child.kill('SIGKILL')); // a failed test must not leave it running
    this.exited = once(this.child, 'close').then(([code]) => code as number | null);
    createInterface(this.child.stderr!).on('line', (line) => this.output.push(line));
  }

  /** Starts the service and waits until it listens. */
  static async start(env: Record<string, string>): Promise<Service> {
    const service = new Service(env);
    const listening = new Promise<string>((resolve) => {
      createInterface(service.child.stdout!).on('line', (line) => {
        service.output.push(line);
        const port = /Listening on port (\d+)/.exec(line)?.[1];
        if (port) resolve(port);
      });
    });
    const port = await Promise.race([listening, service.exited.then(() => null)]);
    if (!port) throw new Error(`The service stopped:\n${service.output.join('\n')}`);
    service.url = `http://127.0.0.1:${port}`;
    return service;
  }

  /** Starts the service with settings it must refuse. */
  static async refuse(env: Record<string, string>): Promise<{ code: number | null; output: string }> {
    const service = new Service(env);
    createInterface(service.child.stdout!).on('line', (line) => service.output.push(line));
    const timer = setTimeout(() => service.child.kill('SIGKILL'), 5000);
    const code = await service.exited;
    clearTimeout(timer);
    return { code, output: service.output.join('\n') };
  }

  get logs(): LogLine[] {
    return this.output.map((line) => JSON.parse(line) as LogLine);
  }

  async stop(): Promise<number | null> {
    this.child.kill('SIGTERM');
    return this.exited;
  }

  post(path: string, body: unknown, headers: Record<string, string> = {}, method = 'POST'): Promise<Response> {
    return fetch(this.url + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }
}

type Attribute = { key: string; value: { stringValue?: string; intValue?: number } };
type OtlpSpan = { traceId: string; spanId: string; parentSpanId?: string; name: string; kind: number };
export type Span = OtlpSpan & { attributes: Record<string, unknown>; scope: string };
type OtlpBody = {
  resourceSpans: { scopeSpans: { scope: { name: string }; spans: (OtlpSpan & { attributes: Attribute[] })[] }[] }[];
};

/** Receives spans the way the OpenTelemetry Collector does. */
export class Collector {
  readonly spans: Span[] = [];
  answersAfter = 0; // ms
  readonly server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      for (const { scopeSpans } of (JSON.parse(body) as OtlpBody).resourceSpans) {
        for (const { scope, spans } of scopeSpans) {
          for (const { attributes, ...span } of spans) {
            const values = attributes.map(({ key, value }) => [key, value.stringValue ?? Number(value.intValue)]);
            this.spans.push({ ...span, scope: scope.name, attributes: Object.fromEntries(values) });
          }
        }
      }
      response.setHeader('content-type', 'application/json');
      setTimeout(() => response.end('{}'), this.answersAfter);
    });
  });

  static async start(): Promise<Collector> {
    const collector = new Collector();
    collector.server.listen(0, '127.0.0.1');
    await once(collector.server, 'listening');
    return collector;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): void {
    this.server.close();
    this.server.closeAllConnections();
  }
}

/**
 * A collector whose process hangs: it never answers. The kernel still takes connections for it (`taken`) until its queue
 * is full, and then ignores new ones (`ignored`), the same as a network that drops every packet.
 */
export class HungCollector {
  readonly #sockets: Socket[] = [];
  #worker!: Worker;
  url = '';

  static async start(connections: 'taken' | 'ignored'): Promise<HungCollector> {
    const collector = new HungCollector();
    collector.#worker = new Worker(
      `const { parentPort, workerData } = require('node:worker_threads');
       const server = require('node:net').createServer();
       server.listen({ port: 0, host: '127.0.0.1', backlog: workerData }, () => {
         parentPort.postMessage(server.address().port);
         Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
       });`,
      { eval: true, workerData: connections === 'ignored' ? 1 : 511 },
    );
    const [port] = (await once(collector.#worker, 'message')) as [number];
    collector.url = `http://127.0.0.1:${port}`;
    if (connections === 'ignored') {
      for (let i = 0; i < 4; i++) collector.#sockets.push(connectTo(port, '127.0.0.1').on('error', () => {}));
      await once(collector.#sockets[0]!, 'connect');
    }
    return collector;
  }

  async stop(): Promise<void> {
    for (const socket of this.#sockets) socket.destroy();
    await this.#worker.terminate();
  }
}
