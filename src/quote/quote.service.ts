import { randomUUID } from 'node:crypto';
import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Database } from '../database.module.js';
import type { NewQuote } from './quote.controller.js';

@Injectable()
export class QuoteService {
  constructor(private readonly database: Database) {}

  /** Fixes the price for the checkout. The same key of the same buyer always gets the first quote. */
  async create(buyerId: string, requestKey: string, { sku_id, quantity }: NewQuote) {
    const price = await this.database
      .selectFrom('price')
      .select(['amount', 'currency'])
      .where('sku_id', '=', sku_id)
      .executeTakeFirst();
    if (!price) throw new NotFoundException('No such price');
    await this.database
      .insertInto('quote')
      .values({
        id: randomUUID(),
        buyer_id: buyerId,
        request_key: requestKey,
        sku_id,
        quantity,
        unit_amount: price.amount,
        total_amount: price.amount * quantity,
        currency: price.currency,
      })
      .onConflict((conflict) => conflict.columns(['buyer_id', 'request_key']).doNothing())
      .execute();
    const quote = await this.database
      .selectFrom('quote')
      .select(['id', 'sku_id', 'quantity', 'unit_amount', 'total_amount', 'currency'])
      .where('buyer_id', '=', buyerId)
      .where('request_key', '=', requestKey)
      .executeTakeFirstOrThrow();
    if (quote.sku_id !== sku_id || quote.quantity !== quantity) {
      throw new UnprocessableEntityException(['idempotency-key: already used for another request']);
    }
    return quote;
  }
}
