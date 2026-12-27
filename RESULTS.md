# Results

Since ECM-57 the technical code and its tests are in [nest-platform](https://github.com/chienhalan5000-ecm/nest-platform). Files named
below that are no longer here, such as `database.module.ts` and `test/outage.test.ts`, are there.

Measured 2026-12-24 on the PC (16 vCPU, 15 GB RAM, Docker 29.8). Other agents used the machine at the same time, so times
and throughput are rough. Versions are the newest on the npm registry on that day; documentation was read in Context7
and on docs.nestjs.com.

| Node.js     | NestJS | TypeScript | PostgreSQL | pg     | Kysely  | Zod   | OpenTelemetry SDK / instrumentations | dbmate |
| ----------- | ------ | ---------- | ---------- | ------ | ------- | ----- | ------------------------------------ | ------ |
| 26.15.1 LTS | 12.7.6 | 7.1.2      | 18.7       | 8.23.1 | 0.29.10 | 4.6.7 | 3.2.0 / http 0.303.0, pg 0.80.0      | 2.39.0 |

## Tests

First run against an empty Nest application: 27 tests, 23 failed (`404 !== 202`, `404 !== 422`, `no http span`, process
does not stop on a wrong setting, ...). After the review below:

    $ npm run check
    Found 0 warnings and 0 errors.
    ✔ ... 37 lines
    ℹ tests 37   ℹ pass 37   ℹ fail 0   ℹ duration_ms 28881

`npm audit`: 0 vulnerabilities. `actionlint` accepts `ci.yml`. The outbox migration contains `infra/relay/schema/outbox.sql`
byte for byte.

**Do the tests notice a defect?** Twelve were made on purpose, one at a time, and each turned its test red: aggregate id
taken from the request instead of the row, outbox insert outside the transaction, `schema_migrations` writable, no down
migration, generated types out of date, unknown fields allowed, PostgreSQL error text in the log, private span attributes
kept, `node:http` not patched, no listener for lost connections, sample module in production, and a shutdown that
fails when the collector is away. Two defects were real and found by the first green run: `logger.ts` imported `pg` before
OpenTelemetry was ready, so no database span existed, and the process ended with code 1 when the collector was away.

## On the shared stack

    $ POST http://pricing:8080/dev/ping {"id":"a20ae5a4-..."}
    202 {"id":"a20ae5a4-141c-4211-9906-23044e97c66a","version":2}

    outbox 2 | pricing.dev.pinged | a20ae5a4-... | 2 | {"id": "a20ae5a4-...", "version": 2}
             | 00-3ededf31d661dfa3e756be055714ef3d-1616c037e1313a86-01

    $ GET http://jaeger:16686/api/traces/3ededf31d661dfa3e756be055714ef3d
    1616c037e1313a86 parent -                POST /dev/ping             2.9ms  http.request.method=POST http.route=/dev/ping
    2288ce269f20df38 parent 1616c037e1313a86 pg-pool.connect            0.2ms  db.system.name=postgresql
    e8546fa6be1600ca parent 1616c037e1313a86 pg.query:BEGIN pricing_db  0.2ms
    bc4048c1097af5fb parent 1616c037e1313a86 pg.query:INSERT pricing_db 0.4ms
    06868937b370e9d0 parent 1616c037e1313a86 pg.query:INSERT pricing_db 0.3ms
    d721b9a5215f9164 parent 1616c037e1313a86 pg.query:COMMIT pricing_db 0.5ms

The stored `traceparent` is the trace and the span of the request. This Jaeger address shows the status code under its old
name `http.status_code`; the service sends `http.response.status_code`, as the test proves.

200 parallel pings of one new id: 200 answers 202 with 200 different versions. In the outbox, ordered by `id`:

     events | distinct_versions | min | max | out_of_order | row_version
        200 |               200 |   1 | 200 |            0 |         200

| Measured                                                                  | Value                                                                 |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Image                                                                     | 319 MB on disk, of which 65 MB `node_modules`; migration image 136 MB |
| Process start until it listens                                            | 0.5 s                                                                 |
| `up --build --wait`, everything cached                                    | 3.5 s; 11 s the first time                                            |
| Memory, idle (`docker stats`, 1 to 5 minutes after start)                 | 48 to 103 MiB; 116 MiB right after the 200 pings; limit 256 MiB       |
| CPU, idle, with the health check that starts a Node.js process every 10 s | 333 ms in 60 s, 0.6 % of one core                                     |
| `docker stop`                                                             | 0.3 s, exit code 0                                                    |

Database outages, eight pings at once:

| State                   | Pings                                                                         | `/readyz`     |
| ----------------------- | ----------------------------------------------------------------------------- | ------------- |
| frozen (`docker pause`) | 503 after 2 s (no free or new connection) or 6 s (a sent query has no answer) | 503 after 1 s |
| running again           | 202 in 13 to 24 ms, without a restart                                         | 200           |
| stopped                 | 503 in 9 to 27 ms                                                             | 503           |

A client that got a 503 while the database was frozen cannot know whether its change was stored.

## Review before other services copy this (2026-12-24)

Tests came first. Before the fixes, 9 of 36 tests failed.

**A write that reported success was lost.** After `query_timeout`, pg stops waiting but the query stays on the wire, and
Kysely puts the connection back into the pool. When the frozen PostgreSQL goes on, it runs the old `BEGIN`, and the next
plain write lands in a transaction that nobody commits. `test/outage.test.ts` puts a small TCP proxy between service and
database that stops forwarding: the insert returned its row, another session saw `0 !== 1`. Now `SafeClient` in
`database.module.ts` ends a connection whose query timed out, and the pool opens a new one. The same run with
`docker pause` instead of the proxy:

    frozen BEGIN DatabaseUnavailable
    write [{"id":"e98605ea-..."}]   other session sees [ { n: 1 } ]
    after 8 x 202                   dev_ping version 9, outbox events 9

`client.end()` is used instead of destroying the socket directly: it is public, it also cuts a connection with a running
query, and the pool sees at once that the connection is unusable. pg offers no error code, so the message
`Query read timeout` is compared; a changed text turns three tests red.

**COMMIT without an answer.** The service answers 503 after 6 s, before it was 500 after 12 s because `ROLLBACK` waited for the
same dead connection. The row and its event are stored together or not at all, and the caller may repeat the request. The
detail text says so. `/dev/ping` counts a repeat as a new ping; a real write that must not happen twice needs its own key.

**The process stopped when PostgreSQL closed a connection in use.** Found by the new tests, not by the review: the pool listens
for lost connections only while they are idle, so ending the backend of a running request killed the service. Fixed, the
request gets a 503.

**500 became 503 when the database does not answer.** Known by where the error comes from: no connection, a connection
that is gone, or SQLSTATE 08xxx, 53300 and 57P01 to 57P03. A missing table, a broken constraint, an unreadable value and a
refused password stay 500. So does a statement that PostgreSQL itself stops after 5 seconds (57014): it did answer.

**Unknown query parameters are refused on every route.** `query.guard.ts` is global and compares the request with what the
handler declares through `@Query`. Validating only in the pipe was not enough: Nest does not call it for a route without
`@Query`. The guard reads the metadata of Nest's decorators, which is not a documented interface; `test/query.test.ts` covers it.

**Changed tests.** `/dev/ping?phone=...` now expects 422, and the number must still appear in no span and no log line. The test
for a hanging request used a locked row; that request now ends with a 503 after 6 s, before the 8 s limit, so
the test sends half a body instead. It passes with the old database code too.

**Do the new tests notice a defect?** Six were made on purpose: connection kept after a timeout, no listener on a connection in
use, every database error as 503, connection errors as 500, guard switched off, no time limit for the stop. Each turned its
tests red.

The migration check in `ci.yml` is the one of `search`. Run in a small repository: new file exit 0; edited, deleted and
renamed file exit 1.

## Only JSON bodies (2026-12-26, ECM-53)

Nest accepts a form as well as JSON, and ignores a body of any other type. So a ping sent as a form was stored and answered 202,
a text body got 422, and `null` and `"x"`, which are JSON, got 400. Found in `catalog`, fixed the same way: `main.ts` reads
every body as JSON. Not JSON is 400, JSON that is no ping is 422. Both new tests in `test/errors.test.ts` were red before
(`202 !== 400`, `400 !== 422`).

The parser refuses a charset other than UTF, for example a form in ISO-8859-1, and an unknown `Content-Encoding` with 415
before it reads the body. Nothing is stored then either. Seen in the review, there is no test for it.

## A stop while the trace collector is away (2026-12-26, ECM-53)

300 pings (1,800 spans), then SIGTERM. Time of each step of `stop()` in `main.ts`:

| Collector               | Closing the application | Last traces, before | Exit code | Last traces, now | Exit code |
| ----------------------- | ----------------------- | ------------------- | --------- | ---------------- | --------- |
| works                   | 2 ms                    | 4 ms                | 0         | 4 ms             | 0         |
| refuses the connection  | 2 ms                    | 1.1 s               | 0         | 1.1 s            | 0         |
| takes it, never answers | 4 ms                    | 2.0 s               | 0         | 2.0 s            | 0         |
| packets dropped         | 2 ms                    | **cut at 8 s**      | **1**     | 2.0 s            | 0         |

The first explanation, groups of 512 spans that wait for each other, was wrong: on a stop the SDK sends all groups at once.
The time limit of the exporter (`timeoutMillis: 2000`) goes to `request.setTimeout()` of Node.js, and that clock starts when the
connection is open. Tried alone with the same kind of agent and a limit of 500 ms: 504 ms when the connection was taken. When the
connection never opened it did not fire at all; the attempt ended after 21 s on the network of the PC, and after 129 s against a
process with a full queue. So only a collector that cannot be reached held up the stop, also with 60 pings. `main.ts` now gives
the whole step 2 s, and ends with code 0 and a warning when something was not sent.

Tests in `test/shutdown.test.ts`, with a collector whose process hangs. Once its queue is full the kernel ignores new
connections, the same as a network that drops packets. Before the fix that test was red (`1 !== 0`). The one with a taken
connection already stopped in time. Defects made on purpose: a limit of 0 turns "sends every waiting trace" red, 4 s turns
"does not even take the connection" red.

Still open: a request that needs more than 6 s of the stop and a collector that is away, both at once, reach the limit of 8 s. Then
the exit code is 1 and the log line blames the request.

## Choices

**PostgreSQL access: Kysely over `pg`, with types generated from the migrated database.** The same mistakes were written
with each library and checked without running a query:

| Mistake                                                     | `pg`      | Kysely with kysely-codegen | PgTyped                      |
| ----------------------------------------------------------- | --------- | -------------------------- | ---------------------------- |
| wrong column in an insert                                   | no        | found                      | found                        |
| required column missing                                     | no        | found                      | no                           |
| text for a bigint column                                    | no        | found                      | not tried                    |
| wrong column in a select                                    | no        | found                      | found                        |
| wrong table                                                 | no        | found                      | found                        |
| wrong column in an expression                               | not tried | found                      | not tried                    |
| wrong column inside raw `sql`                               | no        | **no**                     | found, everything is raw SQL |
| write `published_at`, or `returning` on `outbox` (no right) | not tried | no                         | no                           |
| Packages added at run time                                  |           | 1                          | 3                            |

So raw `sql` and missing rights need a test on a real database with the real roles, which is how all tests here run.
`addToOutbox` accepts only a Kysely `Transaction`, so an event outside a transaction does not compile. PgTyped would
need a second way for lists with optional filters. Drizzle needs the schema a second time in TypeScript, and
`drizzle-kit pull` wrote every daily partition of `outbox` into it, so the file would change each day. TypeORM was not
tried: 25 packages more than `pg`, and entities that repeat the schema.

**HTTP adapter: `@nestjs/platform-node`**, the one Nest recommends since 12.3 and makes the default in 13. A validated POST
without database, one core, 50 connections, two runs each: Node 62k and 57k requests per second, Fastify 52k and 47k,
Express 25k and 28k. It is `node:http` underneath, so it needs no instrumentation of its own.

**OpenTelemetry: seven SDK packages instead of `sdk-node`, and no loader.** Nest 12 is published as ES modules, and
OpenTelemetry documents `--experimental-loader` for that.

|                                                          | http span | db spans  | start  | memory at start |
| -------------------------------------------------------- | --------- | --------- | ------ | --------------- |
| nothing                                                  | **no**    | yes       | 0.33 s | 126 MB          |
| `--experimental-loader`                                  | yes       | yes       | 0.98 s | 184 MB          |
| `module.register()`, deprecated in Node.js 26            | yes       | not tried | 0.73 s | 179 MB          |
| load `node:http` once with `require`, as in `tracing.ts` | yes       | yes       | 0.36 s | 126 MB          |
| the same, without `sdk-node`                             | yes       | yes       | 0.30 s | 112 MB          |

`sdk-node` brings 82 packages (gRPC, Zipkin, Prometheus), the parts used here 36. The route template is set in `tracing.ts`,
because no instrumentation knows the Nest router. IP address, user agent, path and query are removed before export.

**Validation: Zod**, through the pipe that is part of Nest. No dependencies, 12 MB of memory. Valibot needs 3 MB, but Nest
documents that it turns Zod schemas into OpenAPI without another package (not tried). class-validator: 21 MB, five packages, and an unknown field
or `null` passes unless configured.

**Logger: the one in Nest**, with one method replaced. pino writes 560k lines per second against 308k, which does not matter for
a service that logs only errors and business events, and adds 13 packages. Field names follow Go's `slog`.

**Tests: `node:test`**, no packages. Node.js runs the TypeScript files directly, and the service runs compiled, as in
production. Vitest, the default of Nest, adds 58 packages; its mocks and decorator support are not needed when a test talks
to a process. Jest with ts-jest adds 292.

**Others.** `tsc` instead of the Nest CLI (103 packages, and still TypeScript 6). oxlint and Prettier, as in a new Nest
project; Biome does both, but its rule for a forgotten `await` is still in "nursery". No `@nestjs/config` and
`@nestjs/terminus`: `config.ts` and `health.controller.ts` do the same in about 70 lines. Distroless base image: no shell and no npm, 248 MB against 360 MB
for `node:trixie-slim`.

## Not proven

- The way through the relay and Kafka to `search`: the relay was not running. The rows wait in `outbox`.
- `ci.yml` with the migration check has not run on GitHub. Its commands ran on the PC.
- Load, and memory under load. TLS to PostgreSQL.
- A client library that is published only as ES module would not be traced without the loader.
- Two `INSERT` spans of one request look the same: the instrumentation does not set `db.query.summary`.
