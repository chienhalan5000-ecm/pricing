import { type DynamicModule, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool, types } from 'pg';
import type { DB } from './database.types.js';

// PostgreSQL bigint arrives as text. Versions and amounts in minor units fit a number; one that does not is an error.
types.setTypeParser(types.builtins.INT8, (text) => {
  const value = Number(text);
  if (!Number.isSafeInteger(value)) throw new Error('bigint is too large for a number');
  return value;
});

/** Inject this to query. Tables and columns are checked against `database.types.ts`, which the migrations generate. */
export class Database extends Kysely<DB> implements OnApplicationShutdown {
  constructor(connectionString: string) {
    const pool = new Pool({
      connectionString,
      max: 5,
      connectionTimeoutMillis: 2000, // also the longest wait for a free connection
      query_timeout: 6000, // PostgreSQL itself stops a statement of the app role after 5 seconds
    });
    // Without a listener, losing an idle connection would stop the process. The pool replaces it.
    pool.on('error', (error) => new Logger(Database.name).warn('Lost an idle connection', error));
    super({ dialect: new PostgresDialect({ pool }) });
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
