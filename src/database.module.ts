import {
  type DynamicModule,
  Logger,
  Module,
  type OnApplicationShutdown,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import { Client, DatabaseError, Pool, types } from 'pg';
import type { DB } from './database.types.js';

// PostgreSQL bigint arrives as text. Versions and amounts in minor units fit a number; one that does not is an error.
types.setTypeParser(types.builtins.INT8, (text) => {
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw new Error('bigint is too large for a number');
  return value;
});

/**
 * The database did not answer; the client gets a 503. A write that was running, COMMIT included, may or may not be stored.
 */
export class DatabaseUnavailable extends ServiceUnavailableException {
  constructor(cause: unknown) {
    super('The database does not answer. A change may or may not be stored; the request can be repeated', { cause });
  }
}

/** The server is there but takes no work: connection errors, too many connections, stopping or starting. */
const takesNoWork = (error: unknown) =>
  error instanceof DatabaseError && /^(08|53300|57P0[123])/.test(error.code ?? '');

class SafeClient extends Client {
  constructor(config?: ConstructorParameters<typeof Client>[0]) {
    super(config);
    // The running query reports a lost connection. Without a listener it would also stop the process.
    this.on('error', () => {});
  }

  // Kysely uses only this form of `query`, as long as its dialect has no `cursor`.
  override query = (async (text: string, values: unknown[]) => {
    try {
      return await super.query(text, values);
    } catch (error) {
      // pg gives up waiting but leaves the query on the wire. A BEGIN that runs later would swallow the next write on this
      // connection, so the connection must not go back to the pool.
      if ((error as Error).message === 'Query read timeout') void this.end();
      throw this.connection.stream.destroyed || takesNoWork(error) ? new DatabaseUnavailable(error) : error;
    }
  }) as Client['query'];
}

/** Inject this to query. Tables and columns are checked against `database.types.ts`, which the migrations generate. */
export class Database extends Kysely<DB> implements OnApplicationShutdown {
  constructor(connectionString: string) {
    const pool = new Pool({
      Client: SafeClient,
      connectionString,
      max: 5,
      connectionTimeoutMillis: 2000, // also the longest wait for a free connection
      query_timeout: 6000, // PostgreSQL itself stops a statement of the app role after 5 seconds
    });
    // Without a listener, losing an idle connection would stop the process. The pool replaces it.
    pool.on('error', (error) => new Logger(Database.name).warn('Lost an idle connection', error));
    const connect = () =>
      pool.connect().catch((error: unknown) => {
        // A refused password or a missing database is a wrong setting, not an outage.
        throw error instanceof DatabaseError && !takesNoWork(error) ? error : new DatabaseUnavailable(error);
      });
    super({ dialect: new PostgresDialect({ pool: { connect, end: () => pool.end(), options: pool.options } }) });
  }

  /** Runs after the last request has ended. */
  onApplicationShutdown(): Promise<void> {
    return this.destroy();
  }
}

@Module({})
export class DatabaseModule {
  static forRoot(url: string): DynamicModule {
    return {
      module: DatabaseModule,
      global: true,
      providers: [{ provide: Database, useFactory: () => new Database(url) }],
      exports: [Database],
    };
  }
}
