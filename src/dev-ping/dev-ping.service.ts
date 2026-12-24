import { Injectable } from '@nestjs/common';
import { Database } from '../database.module.js';
import { addToOutbox } from '../outbox.js';

@Injectable()
export class DevPingService {
  constructor(private readonly database: Database) {}

  ping(id: string): Promise<{ id: string; version: number }> {
    return this.database.transaction().execute(async (transaction) => {
      const ping = await transaction
        .insertInto('dev_ping')
        .values({ id, version: 1 })
        .onConflict((conflict) =>
          conflict.column('id').doUpdateSet((row) => ({ version: row('dev_ping.version', '+', 1) })),
        )
        .returning(['id', 'version'])
        .executeTakeFirstOrThrow();
      await addToOutbox(transaction, {
        type: 'pricing.dev.pinged',
        aggregateId: ping.id,
        version: ping.version,
        payload: ping,
      });
      return ping;
    });
  }
}
