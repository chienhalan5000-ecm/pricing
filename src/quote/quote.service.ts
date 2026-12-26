import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Database } from '../database.module.js';
import { PriceService } from '../price/price.service.js';
import type { NewQuote } from './quote.controller.js';

@Injectable()
export class QuoteService {
  constructor(
    private readonly database: Database,
    private readonly prices: PriceService,
  ) {}

  /** Fixes the price for the checkout. `order` reads the row by its id. */
  async create(buyerId: string, requestKey: string, { sku_id, quantity, unit_amount }: NewQuote) {
    const price = await this.prices.read(sku_id);
    const unitAmount = unit_amount ?? price.amount;
    return this.database
      .insertInto('quote')
      .values({
        id: randomUUID(),
        buyer_id: buyerId,
        request_key: requestKey,
        sku_id,
        quantity,
        unit_amount: unitAmount,
        total_amount: unitAmount * quantity,
        currency: price.currency,
      })
      .returning(['id', 'sku_id', 'quantity', 'unit_amount', 'total_amount', 'currency'])
      .executeTakeFirstOrThrow();
  }
}
