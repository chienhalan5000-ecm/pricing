import { Controller, Get, Logger, ServiceUnavailableException } from '@nestjs/common';
import { sql } from 'kysely';
import { Allow } from './caller.guard.js';
import { Database } from './database.module.js';

@Controller()
@Allow('everybody')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(private readonly database: Database) {}

  @Get('healthz')
  alive() {
    return { status: 'ok' };
  }

  @Get('readyz')
  async ready() {
    try {
      await sql`SELECT 1`.execute(this.database, { signal: AbortSignal.timeout(1000) });
    } catch (error) {
      this.logger.warn('Not ready', error);
      throw new ServiceUnavailableException('The database does not answer');
    }
    return { status: 'ok' };
  }
}
