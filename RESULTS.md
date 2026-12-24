# Results

Measured 2026-12-24 on the PC (16 vCPU, 15 GB RAM, Docker 29.8). Other agents used the machine at the same time, so times
and throughput are rough. Versions are the newest on the npm registry on that day; documentation was read in Context7
and on docs.nestjs.com.

| Node.js     | NestJS | TypeScript | PostgreSQL | pg     | Kysely  | Zod   | OpenTelemetry SDK / instrumentations | dbmate |
| ----------- | ------ | ---------- | ---------- | ------ | ------- | ----- | ------------------------------------ | ------ |
| 26.15.1 LTS | 12.7.6 | 7.1.2      | 18.7       | 8.23.1 | 0.29.10 | 4.6.7 | 3.2.0 / http 0.303.0, pg 0.80.0      | 2.39.0 |

## Tests

First run against an empty Nest application: 27 tests, 23 failed (`404 !== 202`, `404 !== 422`, `no http span`, process
does not stop on a wrong setting, ...). Now:

    $ npm run check
    Found 0 warnings and 0 errors.
    ✔ ... 27 lines
    ℹ tests 27   ℹ pass 27   ℹ fail 0   ℹ duration_ms 11349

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

| State                   | Pings                                                 | `/readyz`     |
| ----------------------- | ----------------------------------------------------- | ------------- |
| frozen (`docker pause`) | 500 after 2 s (no free connection) or 6 s (no answer) | 503 after 1 s |
| running again           | 202 in 20 to 50 ms, without a restart                 | 200           |
| stopped                 | 500 in 20 to 40 ms                                    | 503           |

A client that got a 500 while the database was frozen cannot know whether its change was stored.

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
- `ci.yml` has not run on GitHub. Its commands ran on the PC.
- Load, and memory under load. TLS to PostgreSQL.
- A client library that is published only as ES module would not be traced without the loader.
- Two `INSERT` spans of one request look the same: the instrumentation does not set `db.query.summary`.
