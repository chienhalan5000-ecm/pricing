import { Database as PlatformDatabase } from '@chienhalan5000-ecm/nest-platform/database';
import type { DB } from './database.types.js';

/** Inject this to query. Tables and columns are checked against `database.types.ts`, which the migrations generate. */
export class Database extends PlatformDatabase<DB> {}
