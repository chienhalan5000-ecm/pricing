import { randomUUID } from 'node:crypto';
import { context, propagation } from '@opentelemetry/api';
import type { Transaction } from 'kysely';
import type { DB, JsonObject } from './database.types.js';

export type OutboxEvent = {
  type: `pricing.${string}`;
  /** The Kafka key: events of one aggregate stay in order. Take it from the stored row, not from the request. */
  aggregateId: string;
  version: number;
  payload: JsonObject;
};

/**
 * Stores an event that the relay sends to `pricing.events`. Write the aggregate row first, in the same transaction:
 * its row lock is what makes the outbox order equal to the version order.
 */
export async function addToOutbox(transaction: Transaction<DB>, event: OutboxEvent): Promise<void> {
  const headers: { traceparent?: string } = {};
  propagation.inject(context.active(), headers);
  // The app role may insert these six columns and may not read the table, so `returning` would fail.
  await transaction
    .insertInto('outbox')
    .values({
      event_id: randomUUID(),
      type: event.type,
      aggregate_id: event.aggregateId,
      version: event.version,
      payload: JSON.stringify(event.payload),
      traceparent: headers.traceparent ?? null,
    })
    .execute();
}
