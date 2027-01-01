# pricing

Owns prices, vouchers and currency. NestJS 12 on Node.js 26, PostgreSQL through Kysely, events through an outbox table.
Today it is a skeleton: health checks and the sample `POST /dev/ping`, which ECM-7 removes. Why each tool was chosen and
what was measured is in [RESULTS.md](RESULTS.md).

## Run and test

Everything runs in containers on the PC, in `/opt/ecm/pricing`. Nothing needs Node.js on the host. Compose may warn about
orphan containers of other services; ignore it and never add `--remove-orphans`.

    npmc() { docker compose -f test/compose.yaml run --rm pricing-test-npm "$@"; }
    # Install. Only this command gets the token; it reads the private packages nest-platform, outbox and contracts.
    NODE_AUTH_TOKEN="$(cat /opt/ecm/secrets/github_packages_read)" \
      docker compose -f test/compose.yaml run --rm -e NODE_AUTH_TOKEN pricing-test-npm ci
    npmc run check       # what CI runs: formatter, linter, type check, build, tests; about 35 s
    npmc run format      # fix the formatting
    npmc run db:types    # after a change in db/migrations
    docker compose -f test/compose.yaml rm -sfv pricing-test-postgres    # when you are done

Start it on the shared dev stack, from `/opt/ecm/compose`:

    docker compose -f compose.yaml -f services/pricing.yaml --profile pricing up -d --build --wait pricing

It listens on `http://pricing:8080` inside the network `ecm-dev`. Traces are in Jaeger, http://100.73.139.102:16686.

## Layout

    src/
      dev-ping/              one folder per feature: module, controller (HTTP, input schema), service (rules, queries)
      main.ts                starts the service with `nest-platform`
      app.module.ts          list of features
      config.ts              every environment variable, checked at start
      database.ts            `Database`: inject it to query
      database.types.ts      generated from the migrations, never edited
      outbox.ts              `addToOutbox()`: publish an event, from the package `outbox`
    db/migrations/           dbmate, plain SQL, up and down
    test/                    starts the built service as a process, with a real PostgreSQL

Start and stop, tracing, logs, errors as problem+json, the check of query parameters, `/healthz`, `/readyz`, the connection to
PostgreSQL and the test helpers come from the package
[nest-platform](https://github.com/chienhalan5000-ecm/nest-platform), with their tests. Change them there and raise the version here. The same holds for the table `outbox`, its migrations and the function that
writes it, from the package [outbox](https://github.com/chienhalan5000-ecm/outbox). Its migrations run before the ones in `db/migrations`,
in the migrate image and in the tests, and have a list of their own, `outbox_migrations`.

**`npm ci` or the image build fails with `E401` or `E403`.** On the PC: `NODE_AUTH_TOKEN` is not set, or the token in
`/opt/ecm/secrets/github_packages_read` is missing or has expired; the owner makes a new classic token with only `read:packages`.
In CI: this repo has lost its read access in the settings of one of the three packages, "Manage Actions access". The running service is not affected.

## Add a feature

1. A migration in `db/migrations`, named `<UTC time>_<what>.sql`, then `npmc run db:types`. Never edit a migration that is
   on `main`. The app role can read and write every new table; revoke what it does not need.
2. A test in `test/` that calls the HTTP API and fails.
3. A folder in `src/` with module, controller and service, copied from `dev-ping`, and one line in `app.module.ts`.

Rules that are easy to miss:

- Access: a new route answers 401 to everybody. `@Public()` from `nest-platform/http` opens one method to everybody, also without
  logging in. Checking who calls comes with ECM-6.
- Input: `@Body({ schema })` with `z.strictObject`, so unknown fields are refused. A route answers 500 while its body or a path
  parameter has no `schema`. `@Query`, `@Headers` and cookies without one are not checked.
- Every body is read as JSON, whatever its content type says. Anything else gets a 400, more than 100 kB a 413,
  and a charset other than UTF or an unknown `Content-Encoding` a 415. No body at all counts as `{}`.
- Query parameters: declare them with `@Query('name')` or `@Query({ schema: z.strictObject({ ... }) })`. Any other one gets a
  422, also on a route without `@Query`. A schema that is not a plain `z.object` or `z.strictObject` declares nothing.
- Events: change the aggregate row first, then call `addToOutbox` with the same transaction. Take `aggregateId` from the
  stored row. `outbox` cannot be read or used with `returning`.
- The schema of an event is in the package [contracts](https://github.com/chienhalan5000-ecm/contracts), a dependency of the tests only.
  Check the payload against it, as `test/dev-ping.test.ts` does. Change it there and raise the version here, never copy it.
- Errors: throw a Nest `HttpException`; its text goes to the client. Any other error becomes a 500 without details.
- No answer from the database becomes a 503 by itself. The change may or may not be stored, because even a COMMIT can go
  unanswered. The caller may repeat the request, so a write that must not happen twice needs a key that recognises the repeat.
- A Kafka consumer has to stop within 6 s: `nest-platform` ends the process after 8 s, and gives the last traces 2 s. What the
  collector has not taken by then is lost, with the log line `Not all of the last traces were sent`.
- Logs: `new Logger(Name)`, then `logger.error('What failed', error, { order_id })`. Never log a payload or personal data.
- Raw `sql` is not checked by the compiler, so it needs a test.
- Never use `import type` for a class that Nest injects.

## Settings

| Variable                                           | Meaning                                                                     |
| -------------------------------------------------- | --------------------------------------------------------------------------- |
| `APP_ENV`                                          | `dev` or `production`. `/dev/ping` exists only in `dev`                     |
| `DATABASE_URL_FILE`                                | path of a file with the `postgres://` URL of `pricing_app`                  |
| `OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT` | name in traces, and the collector, for example `http://otel-collector:4318` |
| `PORT`                                             | default 8080                                                                |

`GET /healthz` answers while the process runs, `GET /readyz` while PostgreSQL answers too; both send `{"status":"ok"}`.
`/readyz` answers 503 when PostgreSQL does not answer within a second.
